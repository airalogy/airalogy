# Airalogy 实验协议架构对照

## 一、旧版架构

旧版把实验说明、数据字段和操作步骤写在同一份文档中。引擎读取协议包时，结合正文和随包提供的代码，确定各项数据的类型、校验规则和计算关系。

### 协议包的组成

| 组成 | 文件名 | 技术名称 | 职责 |
| --- | --- | --- | --- |
| [协议正文](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/docs/airalogy/zh/syntax/basic.md#L10-L24) | `protocol.aimd` | AIMD | 在实验说明中标记变量、步骤和检查点。 |
| [协议配置](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/docs/airalogy/zh/syntax/protocol_toml.md#L17-L41) | `protocol.toml` | TOML | 保存名称、版本、作者等基本信息。 |
| [变量模型](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/docs/airalogy/zh/syntax/aimd-with-type.md#L261-L270) | `model.py` | Pydantic | 定义字段类型、默认值和跨字段校验规则。 |
| [赋值器](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/docs/airalogy/zh/syntax/assigner.md#L5-L15) | `assigner.py` | Python | 声明输入、输出和触发方式，实现计算逻辑。 |

变量模型和赋值器的独立文件均为可选项。作者可以在正文中直接标注字段类型，也可以把计算函数写在正文的代码块中。

![图 1　旧版协议的完整解析过程。橙色标出需要加载代码的环节。](assets/airalogy-protocol/01-legacy.png)

### 解析结果

引擎根据正文生成基础模型，再合并作者提供的[自定义模型](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/packages/pypi/airalogy-engine/src/airalogy_engine/protocol_executor.py#L135-L157)。加载赋值器后，引擎核对计算的输入和输出是否对应已声明的字段，并整理出[计算依赖图](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/packages/pypi/airalogy/src/airalogy/assigner/assigner_base.py#L145-L224)。

[解析结果](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/packages/pypi/airalogy-engine/src/airalogy_engine/protocol_executor.py#L215-L275)包括正文、字段清单、变量结构、赋值规则和依赖图。自定义校验函数保留在模型代码中，引擎在[校验数据](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/packages/pypi/airalogy-engine/src/airalogy_engine/protocol_executor.py#L374-L385)时调用这些函数。

## 二、旧版架构的主要问题

### 1. 同一套语法需要维护两份实现

[编辑工具](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/packages/npm/aimd-core/src/parser/field-parsers.ts#L841-L912)和[执行引擎](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/packages/pypi/airalogy/src/airalogy/markdown/parser/var.py#L427-L492)分别解析协议正文。新增字段语法时，两边都要实现相应的解析规则，并用[共享样例](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/spec/fixtures/protocols/README.md#L1-L13)核对结果。如果只有一侧更新，另一侧就可能无法识别新语法。

### 2. 解析协议包依赖计算环境

旧引擎在[解析阶段](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/packages/pypi/airalogy-engine/src/airalogy_engine/protocol_executor.py#L232-L264)就加载赋值器模块。只要模块在加载时引用了某个计算库，读取完整协议就需要安装这个库。

在仅安装旧版核心包及其依赖的环境中，官方[光纤标定示例](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/examples/protocols/fiber-endface-sensing-calibration/zh-CN/assigner.py#L1-L8)因缺少绘图库而中止解析。此时尚未开始拟合或绘图。单独检查正文语法不受这一依赖影响。

### 3. 计算依赖图的导出顺序不固定

旧版用集合保存计算函数依赖的字段。[导出依赖图](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/packages/pypi/airalogy/src/airalogy/assigner/assigner_base.py#L197-L224)时，引擎直接遍历集合。测试使用同一个双输入函数，以不同的哈希种子启动八个进程，得到两种连线顺序，各出现四次。直接比较导出文件会把顺序差异计入变更。

### 4. 版本比较遗漏部分实验规则

旧版[比较工具](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/packages/pypi/airalogy/src/airalogy/schema_compatibility.py#L259-L285)读取字段结构。本次按旧版语法重写了株高复测规则，并把复测条件从“相差超过一厘米”改为“相差至少一厘米”。恰好相差一厘米时，校验结果改变。由于条件写在函数内，字段结构没变，工具没有报告变更。

![图 2　旧版复测规则测试。字段结构未变，临界值的校验结果发生变化。](assets/airalogy-protocol/02-coverage.png)

旧版把附件标识保存为字符串，文件扩展名未列入[比较范围](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/packages/pypi/airalogy/src/airalogy/schema_compatibility.py#L10-L27)。附件从图片改为数据表后，工具仅报告说明和示例变化，仍判定两个版本兼容。

## 三、新架构的处理方式

### 1. 共用一套协议编译器

[浏览器](../packages/web-shell/src/utils/isomorphicKernel.ts)、[命令行](../apps/cli/src/main.ts)和[服务端](../apps/server/src/core/protocolOps.ts)调用同一套编译器。语法和字段合并规则只需维护一份。各处使用相同的源文件、类型定义和编译器版本，才能稳定复现编译结果。

### 2. 分开编译协议和执行计算

作者在配置中声明计算任务的输入、输出、脚本入口和运行环境。[编译器](../../kernel/packages/protocol-kernel/src/compiler.ts)读取这些声明，核对字段引用，并可检查入口文件是否存在。编译过程无需导入外部脚本及其计算库。

![图 3　外部计算脚本的调用时机。编译阶段保存计算声明，执行阶段加载脚本。](assets/airalogy-protocol/03-compute.png)

### 3. 固定计算依赖的输出顺序

编译器拒绝循环依赖，也不允许多个函数写入同一结果。编译器对节点、输入、输出和连线排序后，再计算[协议摘要](../../kernel/packages/spec/src/jcs.ts)。测试中，仅交换两个输入的声明顺序，八次独立编译得到的摘要均相同。

### 4. 直接比较判断条件和类型限制

作者可为必须确认的[检查项](../../kernel/examples/pea-genomics/02-plant/protocol.toml)写明通过条件和失败提示。程序分别检查确认状态和数据。条件仅能引用[同一阶段直接输入的非表格字段](../../kernel/packages/spec/src/validators.ts)，以免使用过期结果。

[新版比较工具](../../kernel/packages/protocol-kernel/src/compat.ts)检查条件表达式、字段类型、类型版本和允许的文件格式。两套实现对七组复测输入的判断一致，版本比较给出了不同的建议。

| 测试变更 | 旧版判断 | 新版判断 |
| --- | --- | --- |
| 临界值也要求复测 | 字段结构无变化 | 检查条件改变，建议升级主版本。 |
| 附件格式变更 | 兼容，只有注释变化 | 不再接受原格式，建议升级主版本。 |

## 四、新版协议的最终结构

作者维护协议正文和配置文件。正文描述实验步骤和数据采集位置，配置文件补充字段约束、计算规则与检查条件。编译器把两者合并为一份[结构化协议定义](../../kernel/spec/protocol.ir.schema.json)。

![图 4　新版协议结构。校验、计算、版本比较和导出共用同一份编译结果。](assets/airalogy-protocol/04-current.png)

| 组成 | 技术名称 | 职责 |
| --- | --- | --- |
| 协议正文 | AIMD 2.0 | 用标题组织阶段与步骤，用任务列表标记检查项，在正文或表格中放置字段。 |
| 规则配置 | TOML | 区分背景、来源、输入、观测和判定结果，声明字段约束及计算关系。 |
| [计算示例](../../kernel/packages/protocol-kernel/src/recordEngine.ts) | `expr-v1` / `python-worker` | 简单公式写入配置。需要专用计算库时，声明外部脚本及运行环境。 |
| 编译内核 | `@airalogy/protocol-kernel` | 核对引用，整理依赖，生成协议摘要。 |
| 编译结果 | `protocol.ir.json` | 保存文档结构、阶段、字段、检查项、计算图、环境要求和导出规则。 |

**只改说明文字不会改变校验行为。** 外部脚本的算法和运行环境仍需单独验证。

| 对照范围 | 版本 | 源码快照 |
| --- | --- | --- |
| [旧版协议核心](https://github.com/airalogy/airalogy/blob/7c99bc6a9a622432c2383326f80e5241ca425d52/packages/pypi/airalogy/package.json#L1-L6) | `0.20.0` | [`7c99bc6a`](https://github.com/airalogy/airalogy/tree/7c99bc6a9a622432c2383326f80e5241ca425d52) |
| [新版协议内核](../../kernel/packages/protocol-kernel/package.json) | `2.1.0-alpha.1` | `1bab4478` |
