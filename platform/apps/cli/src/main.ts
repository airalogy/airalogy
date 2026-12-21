#!/usr/bin/env node
/**
 * Airalogy 2.1 Unified TypeScript CLI (`airalogy` / `airalogy2`, ADR-008).
 *
 * Subcommands:
 *   compile <protocol_dir> [-o out.json] [--type-contracts file.json]
 *   modernize <protocol_dir> [--in-place] [-o report.json]
 *   validate-record <protocol_ir.json> <record.json>
 *   run-assigners <protocol_dir> <record.json> [--seal] [--include-manual] [-o out.json]
 *   check-compat <old_ir.json> <new_ir.json> [--fail-on-breaking]
 *   serve [--host 127.0.0.1] [--port 8000] [--web-dir ./dist] [--db sqlite:///...]
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import {
  checkIrCompatibility,
  compileProtocolSources,
  migrateAimdToV2,
  ProtocolCompileError,
  RecordEngine,
  TypeRegistry,
} from "@airalogy/protocol-kernel";
import { PythonWorkerBridge, QuickJsSandbox } from "@airalogy/sandbox";
import {
  buildProtocolAndRecordVisualSnapshot,
  inspectAiraCapsule,
  renderVisualSnapshotPng,
  renderVisualSnapshotSvg,
  startServer,
  type VisualSnapshot,
} from "@airalogy/server";

function makeDirEntrypointVerifier(protoDir: string) {
  const root = resolve(protoDir);
  return (entrypoint: string): void => {
    const [relPath, fnName] = entrypoint.split(":");
    if (!relPath || !fnName) {
      throw new ProtocolCompileError(`Invalid python-worker entrypoint '${entrypoint}'`);
    }
    const target = resolve(root, relPath);
    if (!target.startsWith(root) || !existsSync(target)) {
      throw new ProtocolCompileError(`Python worker script '${relPath}' not found in '${protoDir}'`);
    }
    const src = readFileSync(target, "utf8");
    const defRe = new RegExp(`^\\s*(?:async\\s+)?def\\s+${fnName}\\s*\\(`, "m");
    if (!defRe.test(src)) {
      throw new ProtocolCompileError(`Python worker function '${fnName}' not found in '${relPath}'`);
    }
  };
}

function writeOutput(text: string, outputPath?: string): void {
  if (outputPath) {
    mkdirSync(dirname(resolve(outputPath)), { recursive: true });
    writeFileSync(outputPath, text, "utf8");
  } else {
    process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
  }
}

function getFlag(argv: string[], ...names: string[]): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i]!;
    if (names.includes(tok) && i + 1 < argv.length) {
      return argv[i + 1];
    }
    for (const n of names) {
      if (tok.startsWith(`${n}=`)) return tok.slice(n.length + 1);
    }
  }
  return undefined;
}

function hasFlag(argv: string[], ...names: string[]): boolean {
  return argv.some((tok) => names.includes(tok));
}

const VALUE_FLAGS = new Set([
  "-o",
  "--output",
  "--type-contracts",
  "--host",
  "--port",
  "--web-dir",
  "--db",
  "--server",
  "--token",
  "--format",
  "--view",
  "--project",
  "--protocol",
  "--version",
  "--record",
  "--save-image",
  "--session",
  "--kind",
  "--tone",
  "--target-ref",
  "--target-label",
  "--deep-link",
  "--message",
  "--query",
  "--plugin",
]);

function positionalArgs(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i]!;
    if (tok.startsWith("-")) {
      if (!tok.includes("=") && VALUE_FLAGS.has(tok)) {
        i += 1;
      }
      continue;
    }
    out.push(tok);
  }
  return out;
}

function writeBinaryOutput(bytes: Uint8Array, outputPath?: string): void {
  if (!outputPath) {
    throw new Error("Binary image output (PNG) requires '-o <file.png>' or '--save-image <file.png>'.");
  }
  mkdirSync(dirname(resolve(outputPath)), { recursive: true });
  writeFileSync(outputPath, bytes);
}

function inferVisualFormat(explicitFormat: string | undefined, outputPath: string | undefined): "markdown" | "json" | "svg" | "png" {
  if (explicitFormat) {
    const low = explicitFormat.toLowerCase();
    if (low === "md" || low === "markdown") return "markdown";
    if (low === "json") return "json";
    if (low === "svg") return "svg";
    if (low === "png") return "png";
  }
  if (outputPath) {
    const ext = extname(outputPath).toLowerCase();
    if (ext === ".json") return "json";
    if (ext === ".svg") return "svg";
    if (ext === ".png") return "png";
    if (ext === ".md") return "markdown";
  }
  return "markdown";
}

async function emitVisualSnapshotOutput(
  snapshot: VisualSnapshot,
  format: "markdown" | "json" | "svg" | "png",
  outputPath?: string,
): Promise<void> {
  if (format === "png") {
    writeBinaryOutput(await renderVisualSnapshotPng(snapshot), outputPath);
    return;
  }
  if (format === "svg") {
    const svg = snapshot.visual_media.svg_inline ?? renderVisualSnapshotSvg(snapshot);
    writeOutput(`${svg}\n`, outputPath);
    return;
  }
  if (format === "json") {
    writeOutput(`${JSON.stringify(snapshot, null, 2)}\n`, outputPath);
    return;
  }
  writeOutput(`${snapshot.markdown_wireframe}\n`, outputPath);
}

function loadRegistry(argv: string[]): TypeRegistry {
  const contractsPath = getFlag(argv, "--type-contracts");
  if (contractsPath) {
    const parsed = JSON.parse(readFileSync(contractsPath, "utf8")) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as Record<string, unknown>)?.types)
        ? ((parsed as Record<string, unknown>).types as Array<Record<string, unknown>>)
        : [];
    return TypeRegistry.fromTypeContracts(list);
  }
  return new TypeRegistry();
}

export async function runCli(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    console.log(`Airalogy 2.1 TS-Native CLI

Usage:
  airalogy compile <protocol_dir> [-o protocol.ir.json] [--type-contracts contracts.json]
  airalogy modernize <protocol_dir> [--in-place] [-o report.json]
  airalogy validate-record <protocol.ir.json> <record.json>
  airalogy run-assigners <protocol_dir> <record.json> [--seal] [--include-manual] [-o out.json]
  airalogy check-compat <old_ir.json> <new_ir.json> [--fail-on-breaking]
  airalogy visual inspect <protocol_dir|ir.json> [record.json] [--format markdown|json|svg|png] [-o out]
  airalogy visual active [--server http://127.0.0.1:8000] [--token <bearer>] [--fresh] [--save-image page.png] [-o out]
  airalogy visual render [--server http://127.0.0.1:8000] [--token <bearer>] [--view projects|overview|protocol|record|approvals] [--project <id>] [--protocol <id>] [--record <id>] [--browser] [--save-image page.png] [-o out]
  airalogy visual follow --project <id> --action connect|status|disconnect [--since <revision>] [--wait-ms <0-15000>]
  airalogy visual cue [--server http://127.0.0.1:8000] [--token <bearer>] --kind highlight|navigate|suggest_values --message <text> [--target-ref @ref] [--deep-link #...]
  airalogy skill render [--server http://127.0.0.1:8000] [--token <bearer>] [--query <q>] [--include-third-party] [-o SKILL.md]
  airalogy capsule inspect <archive.aira> [--format markdown|json|svg] [-o out]
  airalogy serve [--host 127.0.0.1] [--port 8000] [--db <url>] [--web-dir <dir>]
    The single binary provides CLI tools and an API-only server.
    Use the single-lab distribution for the Web Shell, plugins and worker files.
`);
    return 0;
  }

  const pos = positionalArgs(rest);

  if (cmd === "compile") {
    const protoDir = pos[0];
    if (!protoDir) throw new Error("compile requires <protocol_dir>");
    const aimd = readFileSync(join(protoDir, "protocol.aimd"), "utf8");
    const toml = readFileSync(join(protoDir, "protocol.toml"), "utf8");
    const ir = compileProtocolSources(aimd, toml, {
      registry: loadRegistry(rest),
      verifyPythonEntrypoint: makeDirEntrypointVerifier(protoDir),
    });
    writeOutput(`${JSON.stringify(ir, null, 2)}\n`, getFlag(rest, "-o", "--output"));
    return 0;
  }

  if (cmd === "modernize") {
    const protoDir = pos[0];
    if (!protoDir) throw new Error("modernize requires <protocol_dir>");
    const aimdPath = join(protoDir, "protocol.aimd");
    const tomlPath = join(protoDir, "protocol.toml");
    const result = migrateAimdToV2(
      readFileSync(aimdPath, "utf8"),
      readFileSync(tomlPath, "utf8"),
      {
        registry: loadRegistry(rest),
        verifyPythonEntrypoint: makeDirEntrypointVerifier(protoDir),
      },
    );
    if (hasFlag(rest, "--in-place")) {
      writeFileSync(aimdPath, result.aimd, "utf8");
      writeFileSync(tomlPath, result.toml, "utf8");
    }
    writeOutput(`${JSON.stringify(result, null, 2)}\n`, getFlag(rest, "-o", "--output"));
    return 0;
  }

  if (cmd === "validate-record") {
    const [irPath, recPath] = pos;
    if (!irPath || !recPath) throw new Error("validate-record requires <protocol.ir.json> <record.json>");
    const ir = JSON.parse(readFileSync(irPath, "utf8")) as Record<string, unknown>;
    const record = JSON.parse(readFileSync(recPath, "utf8")) as Record<string, unknown>;
    const engine = new RecordEngine(ir, { typeRegistry: loadRegistry(rest) });
    const issues = engine.validateRecord(record);
    writeOutput(
      `${JSON.stringify(
        {
          valid: issues.length === 0,
          issues: issues.map((i) => ({ code: i.code, path: i.path, message: i.message })),
        },
        null,
        2,
      )}\n`,
    );
    return issues.length === 0 ? 0 : 1;
  }

  if (cmd === "run-assigners") {
    const [protoDir, recPath] = pos;
    if (!protoDir || !recPath) throw new Error("run-assigners requires <protocol_dir> <record.json>");
    const aimd = readFileSync(join(protoDir, "protocol.aimd"), "utf8");
    const toml = readFileSync(join(protoDir, "protocol.toml"), "utf8");
    const reg = loadRegistry(rest);
    const ir = compileProtocolSources(aimd, toml, {
      registry: reg,
      verifyPythonEntrypoint: makeDirEntrypointVerifier(protoDir),
    });
    const record = JSON.parse(readFileSync(recPath, "utf8")) as Record<string, unknown>;
    const engine = new RecordEngine(ir, {
      typeRegistry: reg,
      tsSandboxExecutor: new QuickJsSandbox(),
      workerExecutor: new PythonWorkerBridge({ protocolDir: protoDir }),
    });
    let updated = await engine.evaluateAssigners(record, {
      includeManual: hasFlag(rest, "--include-manual"),
    });
    if (hasFlag(rest, "--seal")) {
      updated = engine.sealRecord(updated);
    }
    writeOutput(`${JSON.stringify(updated, null, 2)}\n`, getFlag(rest, "-o", "--output"));
    return 0;
  }

  if (cmd === "check-compat") {
    const [oldPath, newPath] = pos;
    if (!oldPath || !newPath) throw new Error("check-compat requires <old_ir.json> <new_ir.json>");
    const oldIr = JSON.parse(readFileSync(oldPath, "utf8")) as Record<string, unknown>;
    const newIr = JSON.parse(readFileSync(newPath, "utf8")) as Record<string, unknown>;
    const report = checkIrCompatibility(oldIr, newIr);
    writeOutput(`${JSON.stringify(report, null, 2)}\n`);
    if (hasFlag(rest, "--fail-on-breaking") && report.classification === "breaking") {
      return 2;
    }
    return 0;
  }

  if (cmd === "visual") {
    const sub = pos[0] ?? "active";
    const outPath = getFlag(rest, "-o", "--output");
    const saveImagePath = getFlag(rest, "--save-image");
    const format = inferVisualFormat(getFlag(rest, "--format"), outPath);

    if (sub === "inspect") {
      const targetPath = pos[1];
      const recPath = pos[2];
      if (!targetPath) {
        throw new Error("visual inspect requires <protocol_dir|protocol.ir.json> [record.json]");
      }
      const reg = loadRegistry(rest);
      let ir: Record<string, unknown>;
      if (statSync(targetPath).isDirectory()) {
        const aimd = readFileSync(join(targetPath, "protocol.aimd"), "utf8");
        const toml = readFileSync(join(targetPath, "protocol.toml"), "utf8");
        ir = compileProtocolSources(aimd, toml, {
          registry: reg,
          verifyPythonEntrypoint: makeDirEntrypointVerifier(targetPath),
        }) as unknown as Record<string, unknown>;
      } else {
        ir = JSON.parse(readFileSync(targetPath, "utf8")) as Record<string, unknown>;
      }
      const record = recPath
        ? (JSON.parse(readFileSync(recPath, "utf8")) as Record<string, unknown>)
        : null;
      const snap = buildProtocolAndRecordVisualSnapshot({
        ir,
        record,
        typeRegistry: reg,
      });
      if (saveImagePath) {
        if (extname(saveImagePath).toLowerCase() === ".svg") {
          writeOutput(`${snap.visual_media.svg_inline ?? renderVisualSnapshotSvg(snap)}\n`, saveImagePath);
        } else {
          writeBinaryOutput(await renderVisualSnapshotPng(snap), saveImagePath);
        }
      }
      await emitVisualSnapshotOutput(snap, format, outPath);
      return 0;
    }

    const baseUrl = (getFlag(rest, "--server") ?? process.env.AIRALOGY_URL ?? "http://127.0.0.1:8000").replace(
      /\/+$/,
      "",
    );
    const bearer = (getFlag(rest, "--token") ?? process.env.AIRALOGY_TOKEN ?? "").trim();
    const headers: Record<string, string> = {};
    if (bearer) {
      headers.Authorization = bearer.startsWith("Bearer ") ? bearer : `Bearer ${bearer}`;
    }

    if (sub === "active") {
      const qs = new URLSearchParams();
      const proj = getFlag(rest, "--project");
      const sess = getFlag(rest, "--session");
      if (proj) qs.set("project_id", proj);
      if (sess) qs.set("session_id", sess);
      if (hasFlag(rest, "--fresh")) qs.set("fresh", "true");
      if (saveImagePath || format === "png") qs.set("include_image", "true");

      if (format === "png" || format === "svg") {
        qs.set("format", format);
        const res = await fetch(`${baseUrl}/api/visual/active?${qs.toString()}`, { headers });
        if (!res.ok) throw new Error(`visual active failed (${res.status}): ${await res.text()}`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (format === "png") writeBinaryOutput(bytes, outPath ?? saveImagePath);
        else writeOutput(new TextDecoder().decode(bytes), outPath);
        return 0;
      }

      const res = await fetch(`${baseUrl}/api/visual/active?${qs.toString()}`, { headers });
      if (!res.ok) throw new Error(`visual active failed (${res.status}): ${await res.text()}`);
      const snap = (await res.json()) as VisualSnapshot;

      if (saveImagePath) {
        const imgFmt = extname(saveImagePath).toLowerCase() === ".svg" ? "svg" : "png";
        const imgRes = await fetch(
          `${baseUrl}/api/visual/snapshots/${encodeURIComponent(snap.snapshot_id)}?format=${imgFmt}`,
          { headers },
        );
        if (!imgRes.ok) throw new Error(`Failed to fetch visual image (${imgRes.status})`);
        writeBinaryOutput(new Uint8Array(await imgRes.arrayBuffer()), saveImagePath);
      }

      await emitVisualSnapshotOutput(snap, format, outPath);
      return 0;
    }

    if (sub === "render") {
      const projectId = getFlag(rest, "--project") ?? null;
      const protocolId = getFlag(rest, "--protocol") ?? null;
      const version = getFlag(rest, "--version") ?? null;
      const recordId = getFlag(rest, "--record") ?? null;
      const view =
        getFlag(rest, "--view") ??
        (recordId ? "record" : protocolId ? "protocol" : projectId ? "overview" : "projects");
      const renderer = hasFlag(rest, "--browser") ? "browser_png" : "fast_svg";

      const reqBody = {
        view,
        project_id: projectId,
        protocol_id: protocolId,
        version,
        record_id: recordId,
        renderer,
        include_image: Boolean(saveImagePath || format === "png" || renderer === "browser_png"),
        format: format === "png" || format === "svg" ? format : "json",
      };

      const res = await fetch(`${baseUrl}/api/visual/render`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(reqBody),
      });
      if (!res.ok) throw new Error(`visual render failed (${res.status}): ${await res.text()}`);

      if (format === "png" || format === "svg") {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (format === "png") writeBinaryOutput(bytes, outPath ?? saveImagePath);
        else writeOutput(new TextDecoder().decode(bytes), outPath);
        return 0;
      }

      const snap = (await res.json()) as VisualSnapshot;
      if (saveImagePath) {
        const imgFmt = extname(saveImagePath).toLowerCase() === ".svg" ? "svg" : "png";
        const imgRes = await fetch(
          `${baseUrl}/api/visual/snapshots/${encodeURIComponent(snap.snapshot_id)}?format=${imgFmt}`,
          { headers },
        );
        if (!imgRes.ok) throw new Error(`Failed to fetch rendered visual image (${imgRes.status})`);
        writeBinaryOutput(new Uint8Array(await imgRes.arrayBuffer()), saveImagePath);
      }

      await emitVisualSnapshotOutput(snap, format, outPath);
      return 0;
    }

    if (sub === "follow") {
      const project = getFlag(rest, "--project");
      if (!project) throw new Error("visual follow requires --project <id>");
      const res = await fetch(`${baseUrl}/api/commands/ui.follow_view`, {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: project, action: getFlag(rest, "--action") ?? "status",
          since: getFlag(rest, "--since") ? Number(getFlag(rest, "--since")) : undefined,
          wait_ms: Number(getFlag(rest, "--wait-ms") ?? 0) }),
      });
      if (!res.ok) throw new Error(`Follow View failed (${res.status}): ${await res.text()}`);
      const data = await res.json() as { result: unknown };
      console.log(JSON.stringify(data.result, null, 2));
      return 0;
    }

    if (sub === "cue") {
      const kind = getFlag(rest, "--kind") ?? "highlight";
      const message = getFlag(rest, "--message") ?? pos[1];
      if (!message) {
        throw new Error("visual cue requires --message <text>");
      }
      const res = await fetch(`${baseUrl}/api/visual/cues`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          tone: getFlag(rest, "--tone") ?? "info",
          message,
          project_id: getFlag(rest, "--project") ?? null,
          session_id: getFlag(rest, "--session") ?? null,
          target_ref: getFlag(rest, "--target-ref") ?? null,
          target_label: getFlag(rest, "--target-label") ?? null,
          deep_link: getFlag(rest, "--deep-link") ?? null,
        }),
      });
      if (!res.ok) throw new Error(`visual cue failed (${res.status}): ${await res.text()}`);
      writeOutput(`${JSON.stringify(await res.json(), null, 2)}\n`, outPath);
      return 0;
    }

    throw new Error(`Unknown visual subcommand '${sub}'. Use 'inspect', 'active', 'render', or 'cue'.`);
  }

  if (cmd === "skill") {
    const sub = pos[0] ?? "render";
    if (sub !== "render") {
      throw new Error(`Unknown skill subcommand '${sub}'. Use 'render'.`);
    }
    const baseUrl = (getFlag(rest, "--server") ?? process.env.AIRALOGY_URL ?? "http://127.0.0.1:8000").replace(
      /\/+$/,
      "",
    );
    const bearer = (getFlag(rest, "--token") ?? process.env.AIRALOGY_TOKEN ?? "").trim();
    const headers: Record<string, string> = {};
    if (bearer) {
      headers.Authorization = bearer.startsWith("Bearer ") ? bearer : `Bearer ${bearer}`;
    }
    const qs = new URLSearchParams();
    const q = getFlag(rest, "--query");
    const pid = getFlag(rest, "--plugin");
    if (q) qs.set("query", q);
    if (pid) qs.set("plugin_id", pid);
    if (hasFlag(rest, "--include-third-party")) qs.set("include_third_party", "true");
    const res = await fetch(`${baseUrl}/api/skills/container.md${qs.toString() ? `?${qs.toString()}` : ""}`, {
      headers,
    });
    if (!res.ok) throw new Error(`skill render failed (${res.status}): ${await res.text()}`);
    writeOutput(await res.text(), getFlag(rest, "-o", "--output"));
    return 0;
  }

  if (cmd === "capsule") {
    const sub = pos[0] ?? "inspect";
    if (sub !== "inspect") {
      throw new Error(`Unknown capsule subcommand '${sub}'. Use 'inspect'.`);
    }
    const archivePath = pos[1];
    if (!archivePath) throw new Error("capsule inspect requires <archive.aira>");
    const outPath = getFlag(rest, "-o", "--output");
    const format = inferVisualFormat(getFlag(rest, "--format"), outPath);
    const info = inspectAiraCapsule(new Uint8Array(readFileSync(archivePath)));
    if (format === "svg") {
      if (!info.visual_preview_svg) throw new Error("Capsule has no SVG preview.");
      writeOutput(`${info.visual_preview_svg}\n`, outPath);
      return 0;
    }
    if (format === "json") {
      const { visual_preview_svg: _omitSvg, ...restInfo } = info;
      writeOutput(`${JSON.stringify(restInfo, null, 2)}\n`, outPath);
      return 0;
    }
    writeOutput(`${info.agent_guide_markdown}\n`, outPath);
    return info.digest_verified ? 0 : 1;
  }

  if (cmd === "serve") {
    const host = getFlag(rest, "--host");
    const portRaw = getFlag(rest, "--port");
    const dbUrl = getFlag(rest, "--db");
    const webDir = getFlag(rest, "--web-dir");
    const srv = await startServer({
      ...(host ? { host } : {}),
      ...(portRaw ? { port: Number(portRaw) } : {}),
      ...(dbUrl ? { databaseUrl: dbUrl } : {}),
      ...(webDir ? { webDistDir: resolve(webDir) } : {}),
    });
    await new Promise<void>((resolveStop) => {
      const handleSig = () => {
        srv.stop().finally(resolveStop);
      };
      process.once("SIGINT", handleSig);
      process.once("SIGTERM", handleSig);
    });
    return 0;
  }

  console.error(`Unknown command '${cmd}'. Run 'airalogy --help' for usage.`);
  return 1;
}

const isBunCompiled =
  typeof (import.meta as unknown as { main?: boolean }).main === "boolean"
    ? Boolean((import.meta as unknown as { main?: boolean }).main)
    : false;
const isEntry =
  isBunCompiled ||
  (typeof process !== "undefined" &&
    Boolean(process.argv[1]) &&
    (process.argv[1]!.endsWith("/main.js") ||
      process.argv[1]!.endsWith("/main.ts") ||
      process.argv[1]!.endsWith("/airalogy") ||
      process.argv[1]!.endsWith("/airalogy2")));

if (isEntry) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
