import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/index.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
  "base64",
);
const TINY_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);

function buildUncompressedPdf(text: string): Uint8Array {
  const escaped = text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream = `BT /F1 12 Tf 10 100 Td (${escaped}) Tj ET`;
  const body =
    `%PDF-1.4\n` +
    `1 0 obj << /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream\nendobj\n` +
    `%%EOF\n`;
  return Buffer.from(body, "latin1");
}

function buildFlatePdf(text: string): Uint8Array {
  const escaped = text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream = Buffer.from(`BT /F1 12 Tf 10 100 Td (${escaped}) Tj ET`, "latin1");
  const compressed = deflateSync(stream);
  const head = Buffer.from(
    `%PDF-1.4\n1 0 obj << /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
    "latin1",
  );
  const tail = Buffer.from(`\nendstream\nendobj\n%%EOF\n`, "latin1");
  return Buffer.concat([head, compressed, tail]);
}

function encodeAscii85(input: Uint8Array): string {
  let out = "";
  for (let i = 0; i < input.byteLength; i += 4) {
    const chunk = input.subarray(i, Math.min(i + 4, input.byteLength));
    if (chunk.byteLength === 4 && chunk[0] === 0 && chunk[1] === 0 && chunk[2] === 0 && chunk[3] === 0) {
      out += "z";
      continue;
    }
    const b0 = chunk[0] ?? 0;
    const b1 = chunk[1] ?? 0;
    const b2 = chunk[2] ?? 0;
    const b3 = chunk[3] ?? 0;
    let val = ((b0 << 24) >>> 0) + (b1 << 16) + (b2 << 8) + b3;
    const chars: string[] = new Array(5);
    for (let k = 4; k >= 0; k -= 1) {
      chars[k] = String.fromCharCode((val % 85) + 33);
      val = Math.floor(val / 85);
    }
    out += chars.slice(0, chunk.byteLength + 1).join("");
  }
  return `${out}~>`;
}

function buildAscii85FlatePdf(text: string): Uint8Array {
  const escaped = text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream = Buffer.from(`BT /F1 12 Tf 10 100 Td (${escaped}) Tj ET`, "latin1");
  const encoded = encodeAscii85(deflateSync(stream));
  const body =
    `%PDF-1.4\n` +
    `1 0 obj << /Filter [ /ASCII85Decode /FlateDecode ] /Length ${Buffer.byteLength(encoded, "latin1")} >>\n` +
    `stream\n${encoded}\nendstream\nendobj\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

function buildImageOnlyPdf(): Uint8Array {
  return Buffer.from(
    `%PDF-1.4\n1 0 obj << /Type /XObject /Subtype /Image /Width 1 /Height 1 /Length 4 >>\nstream\n\x00\x00\x00\x00\nendstream\nendobj\n%%EOF\n`,
    "latin1",
  );
}

describe("Waves M1–M3 Multimodal Evidence, Correspondence, MCP Bridge & Preview Refresh", () => {
  it(
    "enforces artifact upload guards, inspects multimodal formats & MCP resources/images, and runs files/knowledge/correspondence/llm/refresh-preview end-to-end",
    async () => {
      const tmpDir = mkdtempSync(join(tmpdir(), "airalogy-mm-"));
      const handle = createApp(
        {
          databaseUrl: `sqlite:///${join(tmpDir, "mm.db")}`,
          storageDir: join(tmpDir, "storage"),
          authRequired: false,
          maxArtifactBytes: 4096,
        },
        { autoDiscoverPlugins: true },
      );

      const originalFetch = globalThis.fetch;
      try {
        await handle.startup();
        const { app, runtime } = handle;

        const cmdRaw = async (
          opId: string,
          body: Record<string, unknown>,
          token?: string,
        ): Promise<{ status: number; data: Record<string, unknown> }> => {
          const headers: Record<string, string> = { "Content-Type": "application/json" };
          if (token) headers.Authorization = `Bearer ${token}`;
          const res = await app.request(`/api/commands/${opId}`, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
          });
          const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
          return { status: res.status, data };
        };

        const cmd = async (opId: string, body: Record<string, unknown>, token?: string) => {
          const r = await cmdRaw(opId, body, token);
          if (r.status >= 400) {
            throw new Error(`${opId} failed (${r.status}): ${JSON.stringify(r.data)}`);
          }
          return r.data;
        };

        const upload = async (
          bytes: Uint8Array,
          filename: string,
          mediaType: string,
          projectId: string | null,
          token?: string,
        ) => {
          const form = new FormData();
          form.append("file", new File([new Uint8Array(bytes)], filename, { type: mediaType }));
          if (projectId !== null) form.append("project_id", projectId);
          const headers: Record<string, string> = {};
          if (token) headers.Authorization = `Bearer ${token}`;
          const res = await app.request("/api/artifacts", { method: "POST", headers, body: form });
          const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
          return { status: res.status, data };
        };

        const issueToken = async (payload: Record<string, unknown>): Promise<string> => {
          const res = await app.request("/api/tokens", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const data = (await res.json()) as { bearer_token?: string };
          expect(res.status, JSON.stringify(data)).toBe(201);
          return String(data.bearer_token);
        };

        const mcpCall = async (
          token: string,
          body: Record<string, unknown>,
          mode: "full" | "on-demand" = "full",
        ) => {
          const res = await app.request(`/api/mcp?mode=${mode}`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(body),
          });
          expect(res.status).toBe(200);
          return (await res.json()) as Record<string, unknown>;
        };

        // Create two projects
        const p1Res = await cmd("org.create_project", {
          request_key: "rk_mm_p1",
          slug: "study_alpha",
          name: "Study Alpha",
        });
        const p2Res = await cmd("org.create_project", {
          request_key: "rk_mm_p2",
          slug: "study_beta",
          name: "Study Beta",
        });
        const proj1 = String((p1Res.result as Record<string, unknown>).project_id);
        const proj2 = String((p2Res.result as Record<string, unknown>).project_id);

        // Issue scoped Bearer tokens
        const readOnlyTok = await issueToken({
          name: "Read-only p1",
          organization_access: "read",
          project_scope: { mode: "selected", project_ids: [proj1] },
          domain_grants: { org: "read", records: "read", "plugin:airalogy.files": "read" },
          direct_risk_ceiling: "none",
        });
        const agentReviewTok = await issueToken({
          name: "Agent write_review p1",
          principal_id: "agt_reviewer_01",
          organization_access: "read",
          project_scope: { mode: "selected", project_ids: [proj1] },
          domain_grants: {
            org: "read",
            records: "write_review",
            "plugin:airalogy.files": "write_review",
            "plugin:airalogy.correspondence": "write_review",
            "plugin:airalogy.analysis": "read",
          },
          direct_risk_ceiling: "low",
        });

        // 1. POST /api/artifacts guards & GET /content headers
        const roUp = await upload(TINY_PNG, "blocked.png", "image/png", proj1, readOnlyTok);
        expect(roUp.status).toBe(403);

        const crossUp = await upload(TINY_PNG, "cross.png", "image/png", proj2, agentReviewTok);
        expect(crossUp.status).toBe(403);

        const noProjUp = await upload(TINY_PNG, "orphan.png", "image/png", null, agentReviewTok);
        expect(noProjUp.status).toBe(403);

        const bigUp = await upload(new Uint8Array(5000), "too_big.bin", "application/octet-stream", proj1, agentReviewTok);
        expect(bigUp.status).toBe(413);

        const pngUp = await upload(TINY_PNG, "sample_plate.png", "image/png", proj1, agentReviewTok);
        expect(pngUp.status).toBe(201);
        const pngId = String(pngUp.data.artifact_id);

        const p2ArtUp = await upload(TINY_PNG, "other_proj.png", "image/png", proj2);
        expect(p2ArtUp.status).toBe(201);
        const p2ArtId = String(p2ArtUp.data.artifact_id);

        const audioUp = await upload(new Uint8Array([0x49, 0x44, 0x33, 0x03]), "memo.mp3", "audio/mpeg", proj1);
        expect(audioUp.status).toBe(201);
        const audioContent = await app.request(`/api/artifacts/${String(audioUp.data.artifact_id)}/content`);
        expect(audioContent.status).toBe(200);
        expect(audioContent.headers.get("content-disposition")).toContain("inline");

        const svgUp = await upload(
          Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
          "diagram.svg",
          "image/svg+xml",
          proj1,
        );
        expect(svgUp.status).toBe(201);
        const svgContent = await app.request(`/api/artifacts/${String(svgUp.data.artifact_id)}/content`);
        expect(svgContent.status).toBe(200);
        expect(svgContent.headers.get("content-disposition")).toContain("attachment");
        expect(svgContent.headers.get("content-security-policy")).toBe("sandbox");

        // 2. artifacts.list, get_meta, inspect (CSV, PDF uncompressed/FlateDecode/image-only)
        const csvUp = await upload(
          Buffer.from('sample_id,reading_mm,note\nS1,12.4,"clean, baseline"\nS2,15.1,ok\n'),
          "bench_counts.csv",
          "text/csv",
          proj1,
        );
        const csvId = String(csvUp.data.artifact_id);
        const pdfPlainUp = await upload(buildUncompressedPdf("Calibration Ledger Row Alpha 42"), "plain.pdf", "application/pdf", proj1);
        const pdfFlateUp = await upload(buildFlatePdf("Compressed Report Beta 99"), "flate.pdf", "application/pdf", proj1);
        const pdfA85FlateUp = await upload(buildAscii85FlatePdf("Stacked Filter Gamma 77"), "a85_flate.pdf", "application/pdf", proj1);
        const pdfScanUp = await upload(buildImageOnlyPdf(), "scanned.pdf", "application/pdf", proj1);

        const listRes = await cmd("artifacts.list", { project_id: proj1 });
        expect(((listRes.result as Record<string, unknown>).items as unknown[]).length).toBeGreaterThanOrEqual(6);

        const metaRes = await cmd("artifacts.get_meta", { project_id: proj1, artifact_id: csvId });
        expect((metaRes.result as Record<string, unknown>).filename).toBe("bench_counts.csv");

        const csvInspect = (await cmd("artifacts.inspect", { project_id: proj1, artifact_id: csvId })).result as Record<string, unknown>;
        expect(csvInspect.kind).toBe("dataset");
        const csvPreview = csvInspect.csv_preview as { headers: string[]; row_count: number; preview_rows: Record<string, string>[] };
        expect(csvPreview.headers).toEqual(["sample_id", "reading_mm", "note"]);
        expect(csvPreview.row_count).toBe(2);
        expect(csvPreview.preview_rows[0]!.note).toBe("clean, baseline");

        const plainInspect = (await cmd("artifacts.inspect", { project_id: proj1, artifact_id: String(pdfPlainUp.data.artifact_id) })).result as Record<string, unknown>;
        expect(plainInspect.has_text_layer).toBe(true);
        expect(plainInspect.needs_vision_ocr).toBe(false);
        expect(String(plainInspect.text)).toContain("Calibration Ledger Row Alpha 42");

        const flateInspect = (await cmd("artifacts.inspect", { project_id: proj1, artifact_id: String(pdfFlateUp.data.artifact_id) })).result as Record<string, unknown>;
        expect(flateInspect.has_text_layer).toBe(true);
        expect(String(flateInspect.text)).toContain("Compressed Report Beta 99");

        const a85Inspect = (await cmd("artifacts.inspect", { project_id: proj1, artifact_id: String(pdfA85FlateUp.data.artifact_id) })).result as Record<string, unknown>;
        expect(a85Inspect.has_text_layer).toBe(true);
        expect(String(a85Inspect.text)).toContain("Stacked Filter Gamma 77");

        const scanInspect = (await cmd("artifacts.inspect", { project_id: proj1, artifact_id: String(pdfScanUp.data.artifact_id) })).result as Record<string, unknown>;
        expect(scanInspect.has_text_layer).toBe(false);
        expect(scanInspect.needs_vision_ocr).toBe(true);

        // 3. MCP on-demand tools, native image block, resources/templates/list, resources/read, prompts
        const onDemandTools = await mcpCall(agentReviewTok, { jsonrpc: "2.0", id: 1, method: "tools/list" }, "on-demand");
        const toolNames = ((onDemandTools.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name);
        expect(toolNames).toContain("artifacts__list");
        expect(toolNames).toContain("artifacts__inspect");

        const mcpInspect = await mcpCall(agentReviewTok, {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "artifacts__inspect", arguments: { project_id: proj1, artifact_id: pngId } },
        });
        const mcpInspectRes = mcpInspect.result as {
          isError: boolean;
          content: Array<Record<string, unknown>>;
          structuredContent: { result: Record<string, unknown> };
        };
        expect(mcpInspectRes.isError).toBe(false);
        const imgBlock = mcpInspectRes.content.find((b) => b.type === "image");
        expect(imgBlock?.mimeType).toBe("image/png");
        expect(imgBlock?.data).toBe(TINY_PNG.toString("base64"));
        expect(mcpInspectRes.structuredContent.result._mcp_media).toBeUndefined();
        const textBlock = mcpInspectRes.content.find((b) => b.type === "text");
        expect(String(textBlock?.text)).not.toContain("_mcp_media");

        const tmplRes = await mcpCall(agentReviewTok, { jsonrpc: "2.0", id: 3, method: "resources/templates/list" });
        const templates = (tmplRes.result as { resourceTemplates: Array<{ uriTemplate: string }> }).resourceTemplates;
        expect(templates.some((t) => t.uriTemplate === "airalogy://artifacts/{artifact_id}")).toBe(true);

        const resPng = await mcpCall(agentReviewTok, {
          jsonrpc: "2.0",
          id: 4,
          method: "resources/read",
          params: { uri: `airalogy://artifacts/${pngId}` },
        });
        expect((resPng.result as { contents: Array<{ blob?: string; mimeType?: string }> }).contents[0]).toMatchObject({
          mimeType: "image/png",
          blob: TINY_PNG.toString("base64"),
        });

        const resCsv = await mcpCall(agentReviewTok, {
          jsonrpc: "2.0",
          id: 5,
          method: "resources/read",
          params: { uri: `airalogy://artifacts/${csvId}` },
        });
        expect((resCsv.result as { contents: Array<{ text?: string }> }).contents[0]?.text).toContain("sample_id,reading_mm");

        const resCross = await mcpCall(agentReviewTok, {
          jsonrpc: "2.0",
          id: 6,
          method: "resources/read",
          params: { uri: `airalogy://artifacts/${p2ArtId}` },
        });
        expect((resCross.error as { code?: number })?.code).toBe(-32002);

        const promptsList = await mcpCall(agentReviewTok, { jsonrpc: "2.0", id: 7, method: "prompts/list" });
        expect(
          ((promptsList.result as { prompts: Array<{ name: string }> }).prompts).some(
            (p) => p.name === "airalogy_triage_raw_material",
          ),
        ).toBe(true);
        const promptGet = await mcpCall(agentReviewTok, {
          jsonrpc: "2.0",
          id: 8,
          method: "prompts/get",
          params: { name: "airalogy_triage_raw_material", arguments: { project_id: proj1, artifact_id: pngId } },
        });
        expect(
          ((promptGet.result as { messages: Array<{ content: { text: string } }> }).messages[0]?.content.text),
        ).toContain(pngId);

        // 4. airalogy.files: lazy discovery, update_item, stage_extraction guards, record_action_outcome
        const filesList = (await cmd("files.list", { project_id: proj1 })).result as {
          items: Array<Record<string, unknown>>;
        };
        expect(filesList.items.some((i) => i.artifact_id === pngId && i.triage_status === "inbox")).toBe(true);

        const updItem = (
          await cmd("files.update_item", {
            request_key: "rk_file_upd_1",
            project_id: proj1,
            artifact_id: pngId,
            source_kind: "photo",
            caption: "Bench plate photograph before incubation",
            captured_at: "2026-03-10",
            triage_status: "in_review",
            tags: ["plate", "baseline"],
          })
        ).result as { item: Record<string, unknown> };
        expect(updItem.item.captured_at).toBe("2026-03-10T00:00:00Z");

        // Reject cross-project source_ref
        const badSrc = await cmdRaw("files.stage_extraction", {
          request_key: "rk_ext_bad_src",
          project_id: proj1,
          title: "Bad ref",
          source_refs: [p2ArtId],
          findings: [{ statement: "Something", confidence: "low" }],
        });
        expect([403, 422]).toContain(badSrc.status);

        // Reject forbidden action prefixes (including via write_review token during ADR-005 preview)
        for (const forbiddenOp of ["org.create_project", "tokens.issue", "approvals.refresh_preview"]) {
          const badAct = await cmdRaw("files.stage_extraction", {
            request_key: `rk_ext_forbid_${forbiddenOp}`,
            project_id: proj1,
            title: "Forbidden action",
            source_refs: [pngId],
            findings: [{ statement: "Observation", confidence: "medium" }],
            proposed_actions: [{ label: "Bad", operation_spec_id: forbiddenOp, payload: {} }],
          });
          expect(badAct.status).toBe(422);
          expect((badAct.data.error as { code?: string })?.code).toBe("forbidden_proposed_action");
        }
        const badActReview = await cmdRaw(
          "files.stage_extraction",
          {
            request_key: "rk_ext_forbid_review_tok",
            project_id: proj1,
            title: "Forbidden action via write_review",
            source_refs: [pngId],
            findings: [{ statement: "Observation", confidence: "medium" }],
            proposed_actions: [{ label: "Bad", operation_spec_id: "org.create_project", payload: {} }],
          },
          agentReviewTok,
        );
        expect(badActReview.status).toBe(422);
        expect((badActReview.data.error as { code?: string })?.code).toBe("forbidden_proposed_action");

        // Reject cross-project payload.project_id
        const badProjAct = await cmdRaw("files.stage_extraction", {
          request_key: "rk_ext_cross_payload",
          project_id: proj1,
          title: "Cross payload",
          source_refs: [pngId],
          findings: [{ statement: "Obs", confidence: "high" }],
          proposed_actions: [
            {
              label: "Note elsewhere",
              operation_spec_id: "knowledge.capture_scratch",
              payload: { project_id: proj2, body: "leak" },
            },
          ],
        });
        expect(badProjAct.status).toBe(403);

        // Valid staged extraction & outcome transitions pending -> partial -> completed
        const staged = (
          await cmd("files.stage_extraction", {
            request_key: "rk_ext_ok_1",
            project_id: proj1,
            title: "Plate baseline extraction",
            summary: "Two proposed actions from CSV + image.",
            source_refs: [pngId, csvId],
            findings: [
              { statement: "S1 reading is 12.4 mm", confidence: "high", evidence_ref: csvId },
              { statement: "Edge mark is faint", confidence: "low", ambiguity_flag: "Faint ink near rim" },
            ],
            proposed_actions: [
              {
                action_id: "a1",
                label: "Save scratch note",
                operation_spec_id: "knowledge.capture_scratch",
                payload: { body: "S1 baseline 12.4 mm" },
              },
              {
                action_id: "a2",
                label: "Skip optional update",
                operation_spec_id: "knowledge.capture_scratch",
                payload: { body: "Optional" },
              },
            ],
          })
        ).result as { extraction_id: string; status: string };
        expect(staged.status).toBe("pending");

        const out1 = (
          await cmd("files.record_action_outcome", {
            request_key: "rk_ext_out_1",
            project_id: proj1,
            extraction_id: staged.extraction_id,
            action_id: "a1",
            outcome: "executed",
            operation_id: "op_01j00000000000000000000001",
          })
        ).result as { status: string };
        expect(out1.status).toBe("partial");

        const out2 = (
          await cmd("files.record_action_outcome", {
            request_key: "rk_ext_out_2",
            project_id: proj1,
            extraction_id: staged.extraction_id,
            action_id: "a2",
            outcome: "dismissed",
          })
        ).result as { status: string };
        expect(out2.status).toBe("completed");

        // 5. airalogy.knowledge 2.2.0: scratchpad & epistemic invariant
        const scratchRes = (
          await cmd("knowledge.capture_scratch", {
            request_key: "rk_scr_1",
            project_id: proj1,
            body: "Quick incubator drift observation\nSaw +0.3 C after door opening.",
          })
        ).result as { note_id: string; title: string; maturity: string };
        expect(scratchRes.maturity).toBe("scratch");
        expect(scratchRes.title).toContain("Quick incubator drift");

        const badScratchEpistemic = await cmdRaw("knowledge.capture_scratch", {
          request_key: "rk_scr_bad_1",
          project_id: proj1,
          body: "Unchecked claim",
          epistemic_status: "empirical_fact",
        });
        expect(badScratchEpistemic.status).toBe(422);
        expect((badScratchEpistemic.data.error as { code?: string })?.code).toBe(
          "scratch_cannot_be_empirical_fact",
        );

        const badScratchClaim = await cmdRaw("knowledge.capture_scratch", {
          request_key: "rk_scr_bad_2",
          project_id: proj1,
          body: "Has fact claim",
          claims: [{ statement: "Definite rule", status: "protocol_rule" }],
        });
        expect(badScratchClaim.status).toBe(422);
        expect((badScratchClaim.data.error as { code?: string })?.code).toBe(
          "scratch_cannot_be_empirical_fact",
        );

        // Default search excludes scratch
        const defaultSearch = (await cmd("knowledge.search", { project_id: proj1 })).result as {
          items: Array<{ note_id: string }>;
        };
        expect(defaultSearch.items.some((n) => n.note_id === scratchRes.note_id)).toBe(false);

        const inclSearch = (
          await cmd("knowledge.search", { project_id: proj1, include_scratch: true })
        ).result as { items: Array<{ note_id: string }> };
        expect(inclSearch.items.some((n) => n.note_id === scratchRes.note_id)).toBe(true);

        const promotedDraft = (
          await cmd("knowledge.promote_scratch", {
            request_key: "rk_scr_prom_1",
            project_id: proj1,
            note_id: scratchRes.note_id,
            target_maturity: "draft",
          })
        ).result as { note_id: string; maturity: string };
        expect(promotedDraft.maturity).toBe("draft");

        const promotedCopy = (
          await cmd("knowledge.promote_scratch", {
            request_key: "rk_scr_prom_2",
            project_id: proj1,
            note_id: scratchRes.note_id,
            target_maturity: "curated",
            create_copy: true,
            title: "Verified Incubator Drift Note",
            epistemic_status: "empirical_fact",
          })
        ).result as { note_id: string; maturity: string };
        expect(promotedCopy.maturity).toBe("curated");
        expect(promotedCopy.note_id).not.toBe(scratchRes.note_id);

        const copyNote = (
          await cmd("knowledge.get_note", { project_id: proj1, note_id: promotedCopy.note_id })
        ).result as { note: { promoted_from_id?: string } };
        expect(copyNote.note.promoted_from_id).toBe(scratchRes.note_id);

        const origNote = (
          await cmd("knowledge.get_note", { project_id: proj1, note_id: scratchRes.note_id })
        ).result as { note: { promoted_to_refs?: string[] } };
        expect(origNote.note.promoted_to_refs ?? []).toContain(promotedCopy.note_id);

        // 6. airalogy.correspondence: .eml import/export, thread grouping, approval gate, blind leak gate
        const boundary = "----=_Part_Test_1234";
        const eml1 = [
          "From: Collaborator <collab@example.org>",
          "To: Lead <lead@demo.lab>",
          "Subject: Shipment Confirmation #77",
          "Date: Tue, 10 Mar 2026 09:00:00 +0000",
          "Message-ID: <msg-root-77@example.org>",
          "MIME-Version: 1.0",
          `Content-Type: multipart/mixed; boundary="${boundary}"`,
          "",
          `--${boundary}`,
          'Content-Type: text/plain; charset="utf-8"',
          "",
          "Attached is the manifest CSV for box 77.",
          `--${boundary}`,
          'Content-Type: text/csv; name="box77.csv"',
          "Content-Transfer-Encoding: base64",
          'Content-Disposition: attachment; filename="box77.csv"',
          "",
          Buffer.from("code,qty\nA,10\n").toString("base64"),
          `--${boundary}--`,
          "",
        ].join("\r\n");

        const imp1 = (
          await cmd("correspondence.import_eml", {
            request_key: "rk_eml_1",
            project_id: proj1,
            raw_eml: eml1,
          })
        ).result as { thread_id: string; message_id: string; attachment_artifact_ids: string[] };
        expect(imp1.attachment_artifact_ids).toHaveLength(1);

        const eml2 = [
          "From: Lead <lead@demo.lab>",
          "To: Collaborator <collab@example.org>",
          "Subject: Re: Shipment Confirmation #77",
          "Date: Wed, 11 Mar 2026 10:30:00 +0000",
          "Message-ID: <msg-reply-77@demo.lab>",
          "In-Reply-To: <msg-root-77@example.org>",
          "Content-Type: text/plain; charset=utf-8",
          "",
          "Received box 77 intact.",
          "",
        ].join("\r\n");

        const imp2 = (
          await cmd("correspondence.import_eml", {
            request_key: "rk_eml_2",
            project_id: proj1,
            raw_eml: eml2,
            direction: "outbound",
          })
        ).result as { thread_id: string; message_id: string };
        expect(imp2.thread_id).toBe(imp1.thread_id);

        const exported = (
          await cmd("correspondence.export_eml", {
            project_id: proj1,
            message_id: imp1.message_id,
            include_attachments: true,
          })
        ).result as { raw_eml: string; media_type: string };
        expect(exported.media_type).toBe("message/rfc822");
        expect(exported.raw_eml).toContain("Shipment Confirmation #77");
        expect(exported.raw_eml).toContain("box77.csv");

        // Draft reply & open blind panel guard
        const panelRes = (
          await cmd("analysis.create_blind_panel", {
            request_key: "rk_bp_1",
            project_id: proj1,
            title: "Morphology Blind Panel",
            options: ["Type A", "Type B"],
            items: [{ item_code: "BLIND-01", true_label: "Control Line V03", source_lot_id: "LOT-903" }],
          })
        ).result as { panel_id: string };

        const leakAttUp = await upload(TINY_PNG, "V03_sheet.png", "image/png", proj1);
        const leakAttId = String(leakAttUp.data.artifact_id);

        const draftRes = (
          await cmd("correspondence.draft_reply", {
            request_key: "rk_draft_1",
            project_id: proj1,
            to_addrs: ["grader@example.org"],
            subject: "Blinded batch BLIND-01 (from V03)",
            body_text: "Please score BLIND-01 and note LOT-903.",
            attachment_artifact_ids: [leakAttId],
            blind_panel_id: panelRes.panel_id,
          })
        ).result as { message_id: string; status: string };
        expect(draftRes.status).toBe("draft");

        // Blocked on subject + body + attachment filename
        const leakSend = await cmdRaw("correspondence.send_message", {
          request_key: "rk_send_leak_1",
          project_id: proj1,
          message_id: draftRes.message_id,
        });
        expect(leakSend.status).toBe(422);
        expect((leakSend.data.error as { code?: string })?.code).toBe("blind_leak_detected");
        const leaks = ((leakSend.data.error as { details?: { leaks?: Array<{ location: string }> } })?.details?.leaks) ?? [];
        expect(leaks.some((l) => l.location === "subject")).toBe(true);
        expect(leaks.some((l) => l.location === "body")).toBe(true);
        expect(leaks.some((l) => l.location.startsWith("attachment:"))).toBe(true);

        // Redact subject/body and remove leaking attachment -> succeeds for admin
        await cmd("correspondence.update_draft", {
          request_key: "rk_draft_clean_1",
          project_id: proj1,
          message_id: draftRes.message_id,
          subject: "Blinded batch BLIND-01",
          body_text: "Please score BLIND-01 independently.",
          attachment_artifact_ids: [],
        });

        // Non-creator agent cannot verify redacted open blind panel (422 blind_panel_unverifiable)
        const nonCreatorBlindSend = await cmdRaw(
          "correspondence.send_message",
          {
            request_key: "rk_send_agent_blind",
            project_id: proj1,
            message_id: draftRes.message_id,
          },
          agentReviewTok,
        );
        expect(nonCreatorBlindSend.status).toBe(422);
        expect((nonCreatorBlindSend.data.error as { code?: string })?.code).toBe(
          "blind_panel_unverifiable",
        );

        // Panel creator (admin) can send once redacted
        const cleanSend = (
          await cmd("correspondence.send_message", {
            request_key: "rk_send_clean_1",
            project_id: proj1,
            message_id: draftRes.message_id,
          })
        ).result as { status: string };
        expect(cleanSend.status).toBe("sent");

        // Unbound draft: agent with write_review cannot send directly (routes to pending_approval)
        const unboundDraft = (
          await cmd("correspondence.draft_reply", {
            request_key: "rk_draft_unbound_1",
            project_id: proj1,
            to_addrs: ["grader@example.org"],
            subject: "Follow-up on grading schedule",
            body_text: "Checking grading schedule for this week.",
          })
        ).result as { message_id: string };

        const draftAgent = await cmd(
          "correspondence.draft_reply",
          {
            request_key: "rk_draft_agent_1",
            project_id: proj1,
            to_addrs: ["grader@example.org"],
            subject: "Agent drafted note",
            body_text: "Staged strictly as draft.",
          },
          agentReviewTok,
        );
        expect(["executed", "pending_approval"]).toContain(draftAgent.status);

        const agentSend = await cmdRaw(
          "correspondence.send_message",
          {
            request_key: "rk_send_agent_1",
            project_id: proj1,
            message_id: unboundDraft.message_id,
          },
          agentReviewTok,
        );
        expect(agentSend.status).toBe(200);
        expect(agentSend.data.status).toBe("pending_approval");
        const pendingSendOpId = String(agentSend.data.operation_id);

        // Timeline includes dated correspondence & file items
        const agenda = (await cmd("timeline.get_agenda", { project_id: proj1 })).result as {
          federated_events: Array<{ source_id?: string; target_menu_id?: string }>;
        };
        const fedSources = new Set((agenda.federated_events ?? []).map((e) => String(e.source_id ?? "")));
        expect(fedSources.has("files_artifacts")).toBe(true);
        expect(fedSources.has("correspondence_threads")).toBe(true);

        // 7. ADR-005 refresh-preview (unchanged digest keeps approved; changed digest resets & supersedes attestations)
        const nonExpRefresh = await app.request(`/api/approvals/${pendingSendOpId}/refresh-preview`, {
          method: "POST",
        });
        expect(nonExpRefresh.status).toBe(409);

        // Approve the pending send ticket with an independent admin attestation
        const approveRes = await app.request(`/api/approvals/${pendingSendOpId}/approve`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ note: "Verified clean blinded wording" }),
        });
        expect(approveRes.status).toBe(200);

        // Force expires_at into the past (unchanged draft)
        await runtime.db.execute(
          "UPDATE core_operations SET expires_at = '2020-01-01T00:00:00Z' WHERE operation_id = :id",
          { id: pendingSendOpId },
        );

        const refreshSameRes = await app.request(`/api/approvals/${pendingSendOpId}/refresh-preview`, {
          method: "POST",
        });
        expect(refreshSameRes.status).toBe(200);
        const refreshSame = (await refreshSameRes.json()) as {
          unchanged: boolean;
          digest_changed: boolean;
          status: string;
          expires_at: string;
        };
        expect(refreshSame.unchanged).toBe(true);
        expect(refreshSame.digest_changed).toBe(false);
        expect(refreshSame.status).toBe("approved");
        expect(Date.parse(refreshSame.expires_at)).toBeGreaterThan(Date.now());

        // Edit the underlying draft so bound_digest changes, then expire and refresh
        await cmd("correspondence.update_draft", {
          request_key: "rk_draft_edit_after_approve",
          project_id: proj1,
          message_id: unboundDraft.message_id,
          body_text: "Updated instructions: please finish grading by Friday.",
        });
        await runtime.db.execute(
          "UPDATE core_operations SET expires_at = '2020-01-01T00:00:00Z' WHERE operation_id = :id",
          { id: pendingSendOpId },
        );

        const refreshChangedRes = await app.request(`/api/approvals/${pendingSendOpId}/refresh-preview`, {
          method: "POST",
        });
        expect(refreshChangedRes.status).toBe(200);
        const refreshChanged = (await refreshChangedRes.json()) as {
          unchanged: boolean;
          digest_changed: boolean;
          status: string;
          ticket: {
            decided_by: string | null;
            preview_details: {
              _attestations?: unknown[];
              _superseded_attestations?: unknown[];
            };
          };
        };
        expect(refreshChanged.digest_changed).toBe(true);
        expect(refreshChanged.unchanged).toBe(false);
        expect(refreshChanged.status).toBe("pending_approval");
        expect(refreshChanged.ticket.decided_by).toBeNull();
        expect(refreshChanged.ticket.preview_details._attestations).toHaveLength(0);
        expect((refreshChanged.ticket.preview_details._superseded_attestations ?? []).length).toBeGreaterThanOrEqual(1);

        // Also verify approvals.refresh_preview core command on an expired pending_approval ticket
        await runtime.db.execute(
          "UPDATE core_operations SET expires_at = '2020-01-01T00:00:00Z' WHERE operation_id = :id",
          { id: pendingSendOpId },
        );
        const cmdRefresh = (
          await cmd("approvals.refresh_preview", {
            request_key: "rk_ref_cmd_1",
            operation_id: pendingSendOpId,
          })
        ).result as { unchanged: boolean; status: string };
        expect(cmdRefresh.unchanged).toBe(true);
        expect(cmdRefresh.status).toBe("pending_approval");

        // 8. llm.inspect_artifact offline fallback, unsupported media type, and real JPEG MIME propagation
        const jpgUp = await upload(TINY_JPEG, "photo.jpg", "image/jpeg", proj1);
        const jpgId = String(jpgUp.data.artifact_id);

        const llmOffline = (
          await cmd("llm.inspect_artifact", {
            project_id: proj1,
            artifact_id: jpgId,
            mode: "ocr",
            offline_only: true,
          })
        ).result as { status: string; offline_fallback: boolean };
        expect(llmOffline.status).toBe("offline_fallback");
        expect(llmOffline.offline_fallback).toBe(true);

        const llmPdf = (
          await cmd("llm.inspect_artifact", {
            project_id: proj1,
            artifact_id: String(pdfScanUp.data.artifact_id),
            mode: "ocr",
          })
        ).result as { status: string; offline_fallback: boolean };
        expect(llmPdf.status).toBe("unsupported_media_type");
        expect(llmPdf.offline_fallback).toBe(true);

        // Verify real image/jpeg MIME sent to upstream endpoint (and in buildReportJobHandler)
        let capturedInspectBody: string | null = null;
        let capturedJobBody: string | null = null;
        globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
          const bodyStr = String(init?.body ?? "");
          if (bodyStr.includes("photo.jpg")) capturedInspectBody = bodyStr;
          else capturedJobBody = bodyStr;
          return new Response(
            JSON.stringify({ choices: [{ message: { content: "Observed clear JPEG specimen." } }] }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }) as typeof fetch;

        await runtime.secrets.setSecret({
          orgId: runtime.config.defaultOrgId,
          projectId: proj1,
          secretKey: "LLM_BASE_URL",
          value: "http://mock-llm.local/v1",
          updatedBy: "admin@demo.lab",
        });
        await runtime.secrets.setSecret({
          orgId: runtime.config.defaultOrgId,
          projectId: proj1,
          secretKey: "LLM_API_KEY",
          value: "sk-test-1234567890",
          updatedBy: "admin@demo.lab",
        });
        await runtime.secrets.setSecret({
          orgId: runtime.config.defaultOrgId,
          projectId: proj1,
          secretKey: "LLM_MODEL",
          value: "mock-vision-1",
          updatedBy: "admin@demo.lab",
        });

        const llmLive = (
          await cmd("llm.inspect_artifact", {
            project_id: proj1,
            artifact_id: jpgId,
            mode: "describe",
          })
        ).result as { status: string; text: string; media_type: string };
        expect(llmLive.status).toBe("ok");
        expect(llmLive.media_type).toBe("image/jpeg");
        expect(llmLive.text).toContain("Observed clear JPEG specimen.");
        expect(capturedInspectBody).toContain(`data:image/jpeg;base64,${TINY_JPEG.toString("base64")}`);

        const llmPlugin = runtime.host.getPlugin("airalogy.llm");
        const factory = llmPlugin?.definition.jobFactories?.["airalogy.llm/report-jobs"];
        expect(typeof factory).toBe("function");
        const built = factory!({
          point: "airalogy.llm/report-jobs",
          id: "test_mime_job",
          plugin_id: "airalogy.llm",
          data: {
            job_type: "airalogy.llm/test-mime",
            title: "MIME Test",
            system_prompt: "Summarize.",
            artifact_fields: [{ field_id: "img", label: "Test JPEG" }],
          },
        });
        if (!built || typeof built[1] !== "function") throw new Error("Expected a single report job handler");
        await built[1]({
          jobId: "job_mime_1",
          orgId: runtime.config.defaultOrgId,
          projectId: proj1,
          protocolId: "test.proto",
          protocolVersion: "1.0.0",
          recordId: null,
          assignerId: "a1",
          assignerNode: {},
          inputs: { img: { artifact_id: jpgId } },
          extraContext: {},
          params: { stage_delay_seconds: 0 },
          secrets: {
            LLM_BASE_URL: "http://mock-llm.local/v1",
            LLM_API_KEY: "sk-test-1234567890",
            LLM_MODEL: "mock-vision-1",
          },
          artifacts: runtime.artifacts,
          updateProgress: async () => {},
        });
        expect(capturedJobBody).toContain(`data:image/jpeg;base64,${TINY_JPEG.toString("base64")}`);

        // 9. workspace.stage_research_draft verifies artifact & external_ref
        const draftStage = (
          await cmd("workspace.stage_research_draft", {
            project_id: proj1,
            target_kind: "knowledge",
            title: "Summary with mixed evidence",
            body_markdown: "Synthesizing photo, email, and curated note.",
            evidence_refs: [
              pngId,
              p2ArtId,
              { kind: "artifact", id: "art_01zzzzzzzzzzzzzzzzzzzzzzzz" },
              imp1.message_id,
              promotedCopy.note_id,
              { kind: "external_ref", id: "msg_!" },
            ],
          })
        ).result as {
          verified_refs: Array<{ kind: string; id: string }>;
          unverified_refs: Array<{ raw: string }>;
        };
        expect(draftStage.verified_refs.some((r) => r.kind === "artifact" && r.id === pngId)).toBe(true);
        expect(draftStage.verified_refs.some((r) => r.kind === "external_ref" && r.id === imp1.message_id)).toBe(true);
        expect(draftStage.verified_refs.some((r) => r.kind === "external_ref" && r.id === promotedCopy.note_id)).toBe(true);
        expect(draftStage.unverified_refs.some((r) => r.raw === p2ArtId)).toBe(true);
        expect(draftStage.unverified_refs.some((r) => r.raw === "art_01zzzzzzzzzzzzzzzzzzzzzzzz")).toBe(true);
        expect(draftStage.unverified_refs.some((r) => r.raw === "msg_!")).toBe(true);
        const evidence = [imp1.message_id, promotedCopy.note_id];
        const query = "workspace.stage_research_draft";
        const draft = { project_id: proj1, target_kind: "knowledge", title: "Check", body_markdown: "Check", evidence_refs: evidence };
        const unknown = ["msg_01zzzzzzzzzzzzzzzzzzzzzzzz", "note_01zzzzzzzzzzzzzzzzzzzzzzzz"];
        expect((await cmd(query, { ...draft, evidence_refs: unknown })).result).toMatchObject({
          verified_refs: [], unverified_refs: unknown.map(raw => ({ raw })),
        });
        expect((await cmd(query, { ...draft, project_id: proj2 })).result).toMatchObject({
          verified_refs: [], unverified_refs: evidence.map(raw => ({ raw })),
        });
        const grant = runtime.buildRoleGrant(runtime.config.defaultOrgId, "admin");
        (grant.domain_grants as Record<string,string>)["plugin:airalogy.correspondence"] = "none";
        const restricted = await runtime.router.invoke(query, draft, {
          grant, orgId: runtime.config.defaultOrgId, actorId: "admin@demo.lab", projectId: proj1,
        });
        expect(restricted.result).toMatchObject({
          verified_refs: [{ id: promotedCopy.note_id }], unverified_refs: [{ raw: imp1.message_id }],
        });
        runtime.host.disablePlugin("airalogy.correspondence", { cascade: true });
        expect((await cmd(query, { ...draft, evidence_refs: [imp1.message_id] })).result)
          .toMatchObject({ verified_refs: [], unverified_refs: [{ raw: imp1.message_id }] });
      } finally {
        globalThis.fetch = originalFetch;
        await handle.shutdown();
        rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
