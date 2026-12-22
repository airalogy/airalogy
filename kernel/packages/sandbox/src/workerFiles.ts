import { closeSync, constants, copyFileSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, relative } from "node:path";
import { tmpdir } from "node:os";
import { OperationError } from "@airalogy/plugin-sdk";

const profile = `(version 1)
(deny default)
(allow process-exec (literal (param "BUN")))
(allow file-read* (literal (param "BUN")) (literal (param "RUNNER")) (subpath (param "PACKAGE"))
  (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share/zoneinfo")
  (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
(allow file-read-metadata)
(allow sysctl-read)
(allow mach-lookup (global-name "com.apple.system.logger"))
(allow process-info* (target self))
(allow signal (target self))
(allow file-read* (literal "/"))`;

function unavailable(message: string): never {
  throw new OperationError("worker_isolation_unavailable", message, { statusCode: 503 });
}

function executable(command: string) {
  const paths = isAbsolute(command) ? [command] : (process.env.PATH ?? "").split(delimiter)
    .filter(isAbsolute).map(dir => join(dir, command));
  const path = paths.find(name => existsSync(name));
  return path ? realpathSync(path) : unavailable("Worker runtime was not found.");
}

// The worker receives a private snapshot, never a recursive mount of the
// installation directory. Side files are relative to the entry directory.
export class WorkerFiles {
  readonly root: string;
  readonly runner: string;
  constructor(entry: string) {
    this.root = realpathSync(mkdtempSync(join(tmpdir(), "airalogy-isolated-")));
    this.runner = join(this.root, entry.endsWith(".ts") ? "runner.ts" : "runner.js");
    try {
      copyFileSync(entry, this.runner);
    } catch {
      this.cleanup();
      unavailable("The trusted worker runner is missing.");
    }
  }

  stage(entry: string, files: string[]) {
    const src = dirname(realpathSync(entry));
    const dst = join(this.root, "plugin");
    if (!Array.isArray(files) || files.length > 256) unavailable("Invalid worker file list.");
    let remaining = 32 * 1024 * 1024;
    for (const name of [basename(entry), ...files]) {
      if (typeof name !== "string" || !/^[\w-][\w./-]*\.(?:[cm]?[jt]s|json|wasm)$/.test(name) ||
          name.split("/").some(part => !part || part.startsWith("."))) unavailable("Invalid worker filename.");
      const source = join(src, name);
      if (relative(src, realpathSync(source)) !== name) unavailable("Expected a local worker file.");
      const fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = fstatSync(fd);
        remaining -= stat.size;
        if (!stat.isFile() || stat.nlink !== 1 || remaining < 0) unavailable("Invalid worker file or bundle size.");
        const target = join(dst, name);
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        writeFileSync(target, readFileSync(fd), { flag: "wx", mode: 0o400 });
      } finally {
        closeSync(fd);
      }
    }
    return join(dst, basename(entry));
  }

  launch(binary: string, launcher: string) {
    const bun = executable(binary);
    const flags = ["--no-env-file", "--no-install", "--smol", "run"];
    if (process.platform === "darwin") {
      return { file: "/usr/bin/sandbox-exec", args: [
        "-D", "BUN=" + bun, "-D", "RUNNER=" + this.runner, "-D", "PACKAGE=" + this.root,
        "-p", profile, bun, ...flags, this.runner,
      ] };
    }
    if (process.platform === "linux") return { file: bun, args: [...flags, launcher, this.root, this.runner] };
    return unavailable("No supported OS sandbox for third-party workers.");
  }

  cleanup() {
    rmSync(this.root, { recursive: true, force: true });
  }
}
