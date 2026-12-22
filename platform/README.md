# Airalogy Platform 2.1 (`2.1.0-alpha.1`)

The workbench lets researchers author protocols, collect records, compare revisions and review proposed agent actions. The server, CLI and Vue web shell all use the [standalone kernel](../kernel/README.md). The kernel compiles AIMD and TOML, validates records and loads extensions. The platform supplies storage, permissions, the review inbox and the user interface.

## How the workspaces fit together

| Source | Used by the platform |
| --- | --- |
| [Protocol kernel](../kernel/packages/protocol-kernel) and [spec](../kernel/packages/spec) | Compile and validate the same protocols in the browser, server and CLI against the [four schemas](../kernel/spec). |
| [Plugin SDK](../kernel/packages/plugin-sdk) and [web SDK](../kernel/packages/plugin-sdk-web) | Define operations and mount the matching controls and pages. |
| [Extension host](../kernel/packages/extension-host) and [sandbox](../kernel/packages/sandbox) | Route commands, prepare changes for approval and run isolated workers. The optional [Python runner](../kernel/tools/python-worker/runner.py) runs compute scripts. |
| [Plugin catalog](../kernel/plugins) | The server discovers plugins and declarative packs. Vite builds lazy web entries from the same [release inventory](../kernel/plugins/bundled.json). |
| [Server](apps/server), [CLI](apps/cli) and [web shell](packages/web-shell) | Host the application, expose MCP tools and present notebook and review workflows. |

Keep `kernel/` and `platform/` next to each other in the same checkout. Each has its own pnpm lockfile. The platform links the six shared packages directly with `link:`. Its installation step runs a frozen install in `../kernel`. The kernel can still build and run its tests independently.

## Documentation & Agent Manuals

- [AGENTS.md](AGENTS.md) — AI Agent Operating Manual & Invariants
- [Airalogy 2.1 Design System & UI Constitution (`design.md`)](design.md) — Dieter Rams × Edward Tufte UI/UX principles, canonical tokens, 3-tier optical centering, and anti-dashboard guardrails
- [skills/airalogy/SKILL.md](skills/airalogy/SKILL.md) — Official External AI Agent Skill (MCP + CLI + Agent Visual Lens)
- [docs/subsystems/README.md](docs/subsystems/README.md) — Subsystems Index
- [LESSONS.md](LESSONS.md) — Hard-Won Engineering & Security Lessons
- [ADR-008: Clean-Slate Full-Stack TypeScript Architecture](docs/adr/008-clean-slate-fullstack-typescript-architecture.md)
- [CHANGELOG.md](CHANGELOG.md)
- [Docker Compose deployment with one or two application servers](deploy/single-lab/README.md)

## Quick Start & Verification

Use Node 22.12 or later in the 22.x line, pnpm 10.15.0 and Bun 1.3.9. For the full suite, install the [kernel test prerequisites](../kernel/README.md#verify-the-workspace). Start at the repository root.

```bash
cd platform
pnpm install --frozen-lockfile
pnpm test:all

# Start single-port server (API + MCP + embedded Web UI) on SQLite
bun apps/server/dist/main.js

# Run live external 7-stage MCP E2E smoke test (including find_tools & QuickJS run_code)
# Only on a disposable instance. Creates a temporary lab and sample records.
bun scripts/mcp-e2e-smoke.ts --base-url http://127.0.0.1:8000 --new-lab

# Build the standalone CLI and API server
pnpm build:binary
```

If you disable install scripts, also run `pnpm --dir ../kernel install --frozen-lockfile` from `platform/`. For development, run `pnpm build:all` first. After editing a shared package or plugin, rebuild it in `../kernel` before testing the production application. The [platform guards](packages/guard-tests/tests/architecture.guard.test.ts) check the resolved package paths and plugin discovery.

## Choosing a distribution

The single binary compiles protocols, validates records and can serve an authenticated API.
With no Web Shell present, `GET /` reports `api-only`. To serve built assets, specify
`airalogy serve --web-dir /path/to/web-shell/dist`. For a complete workspace with matching
plugins, Bun workers, Web Shell and maintenance tools, use the
[single-lab Compose stack](deploy/single-lab/README.md). The optional Python runner needs
its own runtime and scientific dependencies.

Run `bash scripts/smoke-binary.sh ./dist/airalogy` to check the binary in an empty directory.
For a deployment rehearsal, build the three local images as shown in the [CI template](.github/workflows/ci.yml), then run `bash scripts/smoke-single-lab.sh ci-test`.
Pass a previous local server image tag as a second argument to exercise an upgrade.
The script creates two temporary Compose projects and removes their volumes on exit.
Use [the two-server overlay](deploy/single-lab/README.md#two-application-servers) to run
two Bun processes behind nginx with shared PostgreSQL and storage. Run
`bash scripts/smoke-multi-instance.sh ci-test` to exercise simultaneous startup, cross-server
writes and event replay, Linux worker isolation and loss of either server.

### Plugin releases

Only reviewed code packages listed in [kernel/plugins/bundled.json](../kernel/plugins/bundled.json)
can run in process. Keep their manifest IDs and versions in sync with the inventory
and rebuild both server and Web images together. The integration suite compares bundled contributions
with the emitted `plugin-inventory.json`. An incompatible page shows a reload prompt.
Incompatible widgets use their declared fallback.

`AIRALOGY_PLUGIN_DIRS` replaces the default search path with a comma-separated list.
Include the absolute path of `../kernel/plugins` to retain bundled plugins. Extra
directories accept declarative packs or data-only worker registrations. A worker
needs a valid manifest, matching commands and a local Bun entry point. See the
[worker registration example](../kernel/plugins/example/src/worker.registration.json).
The bundled example includes reviewed migrations and native type metadata, which
external directories cannot register. Worker UI pages use an opaque CSP iframe.

### Worker isolation

Keep installation directories under release control. Each third-party worker receives
a private, read-only snapshot of its entry point and the optional `workerFiles` list
from its registration. List dependencies relative to the entry point directory.
Use plain JS, TS, JSON or WASM files, at most 256 additional files and 32 MiB total.
Bundle dependencies ahead of time. Links, parent traversal and automatic package
installation are rejected. The host mediates storage and artifact operations over RPC.

Linux workers require x86-64 or ARM64, [Landlock](https://docs.kernel.org/userspace-api/landlock.html)
ABI 3 or newer and `libseccomp.so.2`. The runtime image supplies the library. The host
kernel must permit both policies. The launcher restricts file access to the snapshot
and runtime dependencies and applies a [seccomp](https://man7.org/linux/man-pages/man2/seccomp.2.html)
system call allowlist before importing plugin code. Workers cannot open network sockets
or write files directly. For local macOS development the launcher requires the deprecated
[`sandbox-exec`](https://manp.gs/mac/1/sandbox-exec) utility and a deny-by-default profile.

If the sandbox cannot start, the server refuses the worker. Environment filtering,
timeouts, frame limits and memory checks remain active. These controls apply to
`third_party_worker` code. Protocol Python jobs and reviewed in-process extensions
have separate trust boundaries. Installation remains an operator action.
