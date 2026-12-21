# Airalogy Platform 2.1 — Subsystems Index

Quick navigation map for both human engineers and AI agents.

| Subsystem | Path | Purpose & Key Entrypoints |
|---|---|---|
| **Canonical Contracts** | `spec/` | 4 JSON Schema Draft 2020-12 specs (`protocol.ir`, `record.envelope`, `plugin.manifest`, `command.manifest`) + ADRs (`docs/adr/001`–`009`) |
| **Isomorphic Spec Validator** | `packages/spec/` (`@airalogy/spec`) | Pure zero-`node:*` AJV Draft 2020-12 validators, RFC 8785 JCS SHA-256 digests, `expr-v1` AST evaluator |
| **Isomorphic Protocol Kernel** | `packages/protocol-kernel/` (`@airalogy/protocol-kernel`) | Pure zero-I/O AIMD 1.0/2.0 + TOML compiler (`compileProtocolSources`), `RecordEngine`, `TypeRegistry`, revision diff/chain, SemVer compat, AIMD 1.0→2.0 lossless migrator |
| **Plugin SDK (Server & Web)** | `packages/plugin-sdk/`, `packages/plugin-sdk-web/` | Typed plugin builders (`definePlugin`, `officialManifest`, `operationSpec`, `derivedType`) and Shadow-DOM `dom-mount-v1` widget/page helpers |
| **[Language and reading](language.md)** | `packages/spec/src/language.ts`, `packages/plugin-sdk-web/src/language.ts` | Account preferences, plugin messages, project glossaries, original text and optional translations |
| **Multi-Tier Physical Sandbox** | `packages/sandbox/` (`@airalogy/sandbox`) | `QuickJsSandbox` (Tier 2 WASM CPU/mem isolation + MCP `run_code`), `BunPluginWorkerHost` (Tier 3 scrubbed child process IPC), `PythonWorkerBridge` (`tools/python-worker/runner.py`) |
| **Extension Host & Router** | `packages/extension-host/` (`@airalogy/extension-host`) | Topological plugin DAG, Tier-1 zero-code packs, `GuardedHostAdapter`, `CommandRouter` (ADR-005 Two-Phase Prepare/Commit + ADR-007 Inter-Plugin Bridge) |
| **Thin Platform Server** | `apps/server/` (`@airalogy/server`) | Hono HTTP API, dual-dialect PostgreSQL 16 + SQLite DB, per-plugin SQL migration runner + runtime SQL jail, Auth/RBAC, CAS Artifact Store, `.aira` ZIP archives, Multimodal MCP Hub (`/api/mcp`), Agent Visual Lens (`/api/visual/*` + `ui.*` operations), Opaque-Origin CSP Iframe Host (`/_sandbox/plugin/*`), Single-Port Static Web Hosting |
| **Unified CLI** | `apps/cli/` (`@airalogy/cli`) | `airalogy compile \| modernize \| validate-record \| run-assigners \| check-compat \| visual \| serve` (supports `bun build --compile` single binary) |
| **Web Shell** | `packages/web-shell/` (`@airalogy/web-shell`) | Pure Vue 3 Lab Notebook & Authoring Workbench using real `@airalogy/protocol-kernel` in-browser, Deep-Link hash routing, Shadow-DOM `window.__AIRALOGY_VISUAL__` & Topbar Agent Lens, per-slot Error Boundaries, CSP iframe mounting |
| **External Agent Skill** | `skills/airalogy/SKILL.md` | Ready-to-install Agent Skill teaching external AI agents MCP, CLI, Deep-Link, and Page Visual Lens workflows |
| **Mechanical Guard Tests** | `packages/guard-tests/` (`@airalogy/guard-tests`) | AST boundary checks, zero-Python-host check, schema parity, bundle budget (`< 512 kB`), fail-closed security invariants |
| **Official & Third-Party Plugins** | `plugins/*` | 17 modular single-package TS plugins / zero-code packs spanning L1 Foundation (`timer`, `code`, `measure`, `inventory`, `workflows`, `llm-reports`, `ai-gateway`), L2 Domain (`bio`, `bioprocess`, `analysis`, `meetings`, `knowledge`, `finance`, `quiz`, `compat-v06`, `example`), and L3 Pack (`cn-demographics`) |
