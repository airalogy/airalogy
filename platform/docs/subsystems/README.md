# Airalogy Platform 2.1 — Subsystems Index

Paths are relative to `platform/`. The [independent kernel](../../../kernel/README.md) owns the shared packages, contracts, plugins and compute runner. The application owns the server, CLI, web shell and deployment.

| Subsystem | Path | Purpose & Key Entrypoints |
|---|---|---|
| **Canonical Contracts** | `../kernel/spec/` | 4 JSON Schema Draft 2020-12 specs (`protocol.ir`, `record.envelope`, `plugin.manifest`, `command.manifest`) + ADRs (`docs/adr/001`–`009`) |
| **Isomorphic Spec Validator** | `../kernel/packages/spec/` (`@airalogy/spec`) | Pure zero-`node:*` AJV Draft 2020-12 validators, RFC 8785 JCS SHA-256 digests, `expr-v1` AST evaluator |
| **Isomorphic Protocol Kernel** | `../kernel/packages/protocol-kernel/` (`@airalogy/protocol-kernel`) | Pure zero-I/O AIMD 1.0/2.0 + TOML compiler (`compileProtocolSources`), `RecordEngine`, `TypeRegistry`, revision diff/chain, SemVer compat, AIMD 1.0→2.0 lossless migrator |
| **Plugin SDK (Server & Web)** | `../kernel/packages/plugin-sdk/`, `../kernel/packages/plugin-sdk-web/` | Typed plugin builders (`definePlugin`, `officialManifest`, `operationSpec`, `derivedType`) and Shadow-DOM `dom-mount-v1` widget/page helpers |
| **[Language and reading](language.md)** | `../kernel/packages/spec/src/language.ts`, `../kernel/packages/plugin-sdk-web/src/language.ts` | Account preferences, plugin messages, project glossaries, original text and optional translations |
| **Multi-Tier Physical Sandbox** | `../kernel/packages/sandbox/` (`@airalogy/sandbox`) | `QuickJsSandbox` (Tier 2 WASM CPU/mem isolation + MCP `run_code`), `BunPluginWorkerHost` (Tier 3 scrubbed child process IPC), `PythonWorkerBridge` (`../kernel/tools/python-worker/runner.py`) |
| **Extension Host & Router** | `../kernel/packages/extension-host/` (`@airalogy/extension-host`) | Topological plugin DAG, Tier-1 zero-code packs, `GuardedHostAdapter`, `CommandRouter` (ADR-005 Two-Phase Prepare/Commit + ADR-007 Inter-Plugin Bridge) |
| **Thin Platform Server** | `apps/server/` (`@airalogy/server`) | Hono HTTP API, dual-dialect PostgreSQL 16 + SQLite DB, per-plugin SQL migration runner + runtime SQL jail, Auth/RBAC, CAS Artifact Store, `.aira` ZIP archives, Multimodal MCP Hub (`/api/mcp`), Agent Visual Lens (`/api/visual/*` + `ui.*` operations), Opaque-Origin CSP Iframe Host (`/_sandbox/plugin/*`), Single-Port Static Web Hosting |
| **Unified CLI** | `apps/cli/` (`@airalogy/cli`) | `airalogy compile \| modernize \| validate-record \| run-assigners \| check-compat \| visual \| serve` (supports `bun build --compile` single binary) |
| **Web Shell** | `packages/web-shell/` (`@airalogy/web-shell`) | Pure Vue 3 Lab Notebook & Authoring Workbench using real `@airalogy/protocol-kernel` in-browser, Deep-Link hash routing, Shadow-DOM `window.__AIRALOGY_VISUAL__` & Topbar Agent Lens, per-slot Error Boundaries, CSP iframe mounting |
| **External Agent Skill** | `skills/airalogy/SKILL.md` | Ready-to-install Agent Skill teaching external AI agents MCP, CLI, Deep-Link, and Page Visual Lens workflows |
| **Platform guards** | `packages/guard-tests/` (`@airalogy/platform-guard-tests`) | Shared package resolution, application boundaries, SQL and iframe isolation, plugin discovery and web bundle size. The [kernel guards](../../../kernel/packages/guard-tests) verify schema parity, package boundaries and the plugin catalog. |
| **Plugins and packs** | [Catalog](../../../kernel/plugins) | The [release inventory](../../../kernel/plugins/bundled.json) identifies trusted entries and isolated workers. Declarative packs provide data-only extensions. |
