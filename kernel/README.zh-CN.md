# Airalogy 协议内核与插件

[English](README.md)

一份实验协议既要让研究者读懂步骤，也要让软件能够检查规则。Airalogy 2.1 把正文和规则编译成同一份结构化定义。编辑器可以解释某个检查项，记录工具可以执行它，审阅者可以追踪它在哪个版本发生了变化。

这个独立工作区包含 TypeScript 内核、插件开发工具、扩展宿主、插件、测试样例和计算运行器。仓库原有的 Python 包和 npm 包继续沿用各自的接口与发布流程。

## 从一次株高复测开始

准备 Node 22.12 及以上的 22.x 版本、pnpm 10.15.0 和 Bun 1.3.9。在仓库根目录执行以下命令。

```sh
cd kernel
pnpm install --frozen-lockfile
pnpm build:core
pnpm demo
```

[示例程序](examples/quickstart.ts)给[单株观测协议](examples/pea-genomics/02-plant/protocol.aimd)增加了一个生长阶段字段。内核第一次编译时找不到这个类型，会拒绝编译。宿主注册[植物学词表](plugins/field-botany/plugin.manifest.json)后，编译器便能解析该字段，并把类型及其版本要求写入协议。

同一株植物，两次读数分别为 40 厘米和 41 厘米。旧规则要求相差超过 1 厘米才复测，新规则要求相差至少 1 厘米就复测。字段没有变化，这次观测的处理方式却变了。[版本比较器](packages/protocol-kernel/src/compat.ts)会定位到 `repeat_height` 的判断条件，报告 `check_guard_changed`，建议升级主版本。示例会检查这一结果并打印两份协议摘要。

## 六个包如何协作

| 包 | 负责什么 | 接入方提供什么 |
| --- | --- | --- |
| [`@airalogy/spec`](packages/spec/src) | 契约校验、表达式求值和摘要计算 | 待检查的数据 |
| [`@airalogy/protocol-kernel`](packages/protocol-kernel/src) | 协议编译、记录处理、迁移和兼容性比较 | 正文、配置、类型注册表及可选的计算执行器 |
| [`@airalogy/plugin-sdk`](packages/plugin-sdk/src) | 插件定义、操作类型和宿主接口 | 插件清单和处理函数 |
| [`@airalogy/plugin-sdk-web`](packages/plugin-sdk-web/src) | 控件注册、交互和降级显示 | DOM 挂载位置与应用回调 |
| [`@airalogy/extension-host`](packages/extension-host/src) | 依赖排序、权限检查和命令路由 | 获准运行的插件、宿主适配器和操作存储 |
| [`@airalogy/sandbox`](packages/sandbox/src) | QuickJS 脚本、Bun 工作进程和 Python 调用 | 执行限额、运行环境和允许访问的资源 |

### 先编译协议，再执行计算

[编译器](packages/protocol-kernel/src/compiler.ts)读取 AIMD 正文和 TOML 规则，核对字段引用，整理计算依赖。生成的[协议中间表示](spec/protocol.ir.schema.json)记录了字段、检查条件、计算图和运行环境要求。编译过程中无需连接数据库，也无需导入协议声明的 Python 脚本及其依赖。

[记录引擎](packages/protocol-kernel/src/recordEngine.ts)按编译结果检查数据。[记录契约](spec/record.envelope.schema.json)把原始观测、计算结果、检查状态和来源信息保存在一起。内容摘要和修订摘要分别支持[内容比对与修订链核验](packages/protocol-kernel/src/recordDiff.ts)。数据保存位置和访问权限由应用决定。

### 用契约扩展领域能力

[插件清单](spec/plugin.manifest.schema.json)描述插件提供的能力及依赖，[命令清单](spec/command.manifest.schema.json)描述可调用的操作。文档工具可以单独使用编译器。需要自定义数据类型时，接入类型注册表。需要执行跨插件操作时，再接入扩展宿主。

宿主根据必需依赖安排加载顺序，拒绝循环依赖，并检查跨插件调用的权限。需要审批的操作可以分开准备结果和提交变更。接入方负责持久化事务和审批界面。

插件目录共 39 个。[内置清单](plugins/bundled.json)列出 32 个进程内插件和 1 个独立工作进程示例，另有 6 个声明式扩展包。部分声明式扩展包也提供 TypeScript 辅助代码，因此不能直接用 `package.json` 数量统计插件。

| 需求 | 可以从这里读起 |
| --- | --- |
| 增加专业词表 | [植物学词表](plugins/field-botany/plugin.manifest.json)从内核的枚举类型派生新类型。 |
| 增加数据类型和控件 | [计时器](plugins/timer/src/server.ts)把倒计时数据与[网页控件](plugins/timer/src/web)配套提供。 |
| 增加项目台账 | [画廊示例](examples/resource-registers/gallery/plugin.manifest.json)通过设施插件声明展厅和藏品。 |
| 接入独立工作进程 | [Acme 示例](plugins/example/src/worker.registration.json)用数据文件声明入口、命令和依赖文件。 |

### 宿主决定代码如何运行

接入方选择可信的进程内代码和允许插件调用的服务。QuickJS 为脚本设置执行限额。第三方 Bun 插件在独立进程中读取受限的文件快照，系统无法提供隔离时，宿主拒绝启动该进程。[Python 运行器](tools/python-worker/runner.py)单独处理协议明确声明的计算任务，部署方需要为其配置相应的执行环境。

## 验证独立工作区

```sh
pnpm test:all
```

这条命令构建核心包和插件，执行类型检查、契约测试、架构检查、内核测试、沙箱测试、宿主测试及上面的示例。完整测试还会调用 Python 和操作系统的隔离设施。建议准备 Python 3.13 和 `uv`。Linux 需要 Landlock ABI 3 或更高版本及 `libseccomp.so.2`，macOS 需要 `sandbox-exec`。[内核 CI](../.github/workflows/kernel.yml)还会检查生成的契约代码是否与仓库一致。

[插件目录测试](packages/guard-tests/tests/catalog.test.ts)检查各插件的注册信息和工作进程元数据。实际存储、身份认证、页面挂载和外部服务连接由接入方验证。这个工作区不含平台服务端、命令行应用和网页外壳，也不会发布软件包。
