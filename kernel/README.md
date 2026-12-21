# Airalogy protocol kernel and plugins

[中文说明](README.zh-CN.md)

A protocol is a document a researcher can read and a set of rules a program can check. This workspace compiles both into one versioned representation. An editor can explain a rule, a notebook can apply it to a record, and a reviewer can compare it across versions.

The 2.1 alpha runs as an independent pnpm workspace. It includes the TypeScript packages, plugin sources, test fixtures and a compute runner. The existing Python and npm packages at the repository root keep their own APIs and release process.

## Try one change to a measurement rule

Use Node 22.12 or later in the 22.x line, pnpm 10.15.0 and Bun 1.3.9. Start at the repository root.

```sh
cd kernel
pnpm install --frozen-lockfile
pnpm build:core
pnpm demo
```

The [example](examples/quickstart.ts) adds a growth-stage field to a [plant observation protocol](examples/pea-genomics/02-plant/protocol.aimd). The compiler rejects the field until the host registers the [botany vocabulary](plugins/field-botany/plugin.manifest.json). After registration, the same compiler resolves the new type and records its version requirement.

Now consider two height readings of 40 cm and 41 cm. The original rule requires a repeat when the difference exceeds 1 cm. The revised rule requires a repeat at 1 cm as well. Both readings still fit the same fields. The [compatibility checker](packages/protocol-kernel/src/compat.ts) reports `check_guard_changed` for `repeat_height` and recommends a major version change. The example asserts that result and prints both protocol digests.

## Where the boundaries are

| Package | What it owns | What the caller supplies |
| --- | --- | --- |
| [`@airalogy/spec`](packages/spec/src) | Contract validation, expressions and canonical digests | Plain data |
| [`@airalogy/protocol-kernel`](packages/protocol-kernel/src) | AIMD and TOML compilation, records, migration and compatibility | Source text, registered types and optional executors |
| [`@airalogy/plugin-sdk`](packages/plugin-sdk/src) | Plugin definitions, operation types and host interfaces | Manifests and handlers |
| [`@airalogy/plugin-sdk-web`](packages/plugin-sdk-web/src) | Widget registration, controls and fallback rendering | A DOM mount point and application callbacks |
| [`@airalogy/extension-host`](packages/extension-host/src) | Dependency resolution, permissions and command routing | Approved plugins, a host adapter and an operation store |
| [`@airalogy/sandbox`](packages/sandbox/src) | QuickJS execution, Bun workers and the Python bridge | Execution limits, runtime binaries and permitted resources |

### Compile before executing

The [compiler](packages/protocol-kernel/src/compiler.ts) combines AIMD structure with TOML constraints, checks references and orders computation dependencies. The resulting [protocol IR](spec/protocol.ir.schema.json) describes the fields, checks, computation graph and runtime requirements. Reading it requires no database or browser. Compiling a declaration for a Python function does not import that function or its dependencies.

The [record engine](packages/protocol-kernel/src/recordEngine.ts) uses the compiled rules. A [record envelope](spec/record.envelope.schema.json) keeps observations, derived results, checks and provenance together. Separate content and revision digests support [record comparison and revision checks](packages/protocol-kernel/src/recordDiff.ts). Callers still decide where records are stored and who may change them.

### Extend through contracts

The [plugin manifest](spec/plugin.manifest.schema.json) describes contributions and dependencies. The [command manifest](spec/command.manifest.schema.json) describes operations. An application can embed the compiler alone, add a type registry, or run the extension host when it needs commands. The host orders hard dependencies, rejects cycles and checks permissions when one plugin calls another. Operations that need review can separate preparation from the final write. The integrating application supplies durable transactions and the approval interface.

The catalog contains 39 plugin directories. The [inventory](plugins/bundled.json) identifies 32 in-process entries and one worker example. Six directories provide declarative packs. Some packs also include TypeScript helpers, so counting package manifests gives a different total.

| Goal | Starting point |
| --- | --- |
| Add a controlled vocabulary | [Field botany](plugins/field-botany/plugin.manifest.json) derives types from a core enum. |
| Add a reusable type and a widget | [Timer](plugins/timer/src/server.ts) pairs a countdown type with [web controls](plugins/timer/src/web). |
| Add a new resource register | [Gallery](examples/resource-registers/gallery/plugin.manifest.json) contributes to the facilities plugin. |
| Inspect a worker integration | [Acme example](plugins/example/src/worker.registration.json) declares its entry point, commands and files as data. |

### Keep execution authority with the host

Treat in-process code as trusted. The host decides which plugins to load and which services to expose. QuickJS runs bounded scripts. Third-party Bun workers use a separate process and a restricted file snapshot. A missing OS isolation facility prevents worker startup. The [Python runner](tools/python-worker/runner.py) is a separate path for explicitly configured computation. Its operator must provide an appropriate execution environment.

## Verify the workspace

```sh
pnpm test:all
```

This builds the packages and plugin entries, type-checks the workspace, runs the contract, architecture, kernel, sandbox and host suites, then runs the example. Full tests also exercise the Python bridge and OS worker isolation. Use Python 3.13 with `uv` and either Linux with Landlock ABI 3 or later and `libseccomp.so.2`, or macOS with `sandbox-exec`. The [kernel workflow](../.github/workflows/kernel.yml) checks the generated schemas for drift.

The [catalog tests](packages/guard-tests/tests/catalog.test.ts) check registrations, including the worker metadata, without starting an application. Storage, identity, UI mounting and real provider connections remain integration responsibilities. This workspace contains no platform server, CLI or web shell and does not publish packages.
