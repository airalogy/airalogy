# `airalogy 0.19.0` 架构问题及下游 UI / UX / 计算 / Records 级联影响分析报告

> **定位**：独立工程审查报告，聚焦核心协议 SDK **`airalogy 0.19.0`**（`github.com/airalogy/airalogy`）在类型系统、注册表、Assigner 计算模型、Record 校验与契约演进上的源码级问题，并追踪这些问题如何向下游 **`airalogy/aimd`**（前端渲染与记录器组件库）与 **`airalogy/airalogy-platform`**（Web 平台、Protocol 执行器、Records 导入/导出与 MCP 外部接入层）逐级传导放大。  
> **写作原则**：所有论断均绑定至远程仓库不可变 Tag / Commit SHA 的精确文件与行号，零凭空推断；文内所有链接均已通过远程源码校验。

---

## 0. 分析范围与固定代码基线

为保证代码链接与行号永久不漂移，本报告所有远程源码链接均锁定到以下三个仓库的不可变引用（Tag 或 Commit SHA）：

| 仓库 | 锁定引用（Ref） | 对应 Commit SHA | 角色 |
| :--- | :--- | :--- | :--- |
| [airalogy/airalogy](https://github.com/airalogy/airalogy/tree/engine-image-v0.19.0) | `engine-image-v0.19.0` | `989a4ce2f091ab6080ad15cf9bb86728921acb4a` | 核心 Python SDK（`packages/pypi/airalogy/pyproject.toml` 声明 `version = "0.19.0"`） |
| [airalogy/aimd](https://github.com/airalogy/aimd/tree/fe0d15f8317faa20c2133fb845b70bf0208dbadb) | `fe0d15f8317faa20c2133fb845b70bf0208dbadb` | `fe0d15f8317faa20c2133fb845b70bf0208dbadb` | AIMD 前端生态四包（`aimd-core` / `aimd-editor` / `aimd-recorder` / `aimd-renderer`） |
| [airalogy/airalogy-platform](https://github.com/airalogy/airalogy-platform/tree/v0.6.0) | `v0.6.0` | `6bfcdafb664df355081b235caf7f57d53d525b48` | 下游科研协作平台（FastAPI API + 隔离执行器 + Vue 3 Web + MCP 接口） |

> 注：经实测核验，`BUG-001`（`export_dependency_graph_to_dict` 无序集合遍历）在 `airalogy/airalogy` 默认分支 `main` 上截至检查时仍未修复。

---

## 1. 核心诊断总览：根因与下游级联传导链

`airalogy 0.19.0` 的根本问题并非“功能不够多”，而在于**核心协议层承担了过多领域特化与宿主耦合职责，同时却缺少清晰的跨端插件契约（Schema × UI Widget × Runtime × Serializer）**。结果是“上游核心每加一个内建概念，下游三套系统都要被迫硬编码承接或保守封堵”。

```mermaid
flowchart LR
    subgraph Core["airalogy 0.19.0 核心层根因"]
        T1["46+ 垂类类型硬编码 + built_in_types 双轨负债"]
        T2["registry.py 半插件化（无 UI/版本/降级契约）"]
        A1["AssignerBase 全局类状态 + 无序 set 图导出"]
        A2["Client JS 6 正则校验 + 无运行依赖契约"]
        R1["Record 缺 step/check 校验 + SHA-1 静默跳过"]
        R2["model_sync 仅查 4 基础类型 + schema_compat 盲区"]
    end

    subgraph UI["下游 UI / 构建层 (aimd & Web)"]
        U1["DNASequence 膨胀为 2,602 行 Vue/TS + 强拉 React 19/SeqViz"]
        U2["CodeStr 强拉 Monaco → Web 构建需 6 GB 堆内存"]
        U3["Platform 维护两套表单栈 + airalogy_type 双键分支"]
    end

    subgraph UX["下游 UX / 交互层"]
        X1["17 种 FileId* 异构预览器 + subvars 窄表体验失控"]
        X2["打字防抖补丁 (isTyping) 与 Assigner 竞态"]
        X3["ResourceRef 隐式绑定宿主异步权限查询"]
    end

    subgraph Comp["下游 Compute / Executor 层"]
        C1["MCP 发布间歇性 409（跨子进程 PYTHONHASHSEED 抖动）"]
        C2["被迫子进程/容器隔离协议 + 硬编码 12 个科学重包"]
        C3["Client Assigner 解析器在 3 个仓库重复维护"]
    end

    subgraph Rec["下游 Records / MCP / 兼容性层"]
        D1["MCP external_access 拒绝所有 airalogy_type 字段 (422)"]
        D2["破坏性类型/子模型变更被误判为 compatible (patch)"]
        D3["非法 sha1 / 错误 step-check / 非同步 model.py 静默放行"]
    end

    T1 --> U1
    T1 --> U2
    T1 --> U3
    T1 --> X1
    T2 --> U3
    T2 --> X3
    T2 --> D1
    A1 --> C1
    A1 --> C2
    A2 --> C2
    A2 --> C3
    U3 --> X2
    R1 --> D3
    R2 --> D2
    R2 --> D3
```

### 跨环节影响总表

| 编号 | `airalogy 0.19.0` 核心源码问题 | 受影响下游环节 | 严重度 | 典型下游症状 |
| :--- | :--- | :--- | :--- | :--- |
| **TYPE-01** | `types/` 硬编码 46+ 跨领域类型（含中国人口学、GenBank DNA、17 种文件扩展名、7 种代码语言）及重复声明 | UI / UX / 维护 | **高** | 核心包持续膨胀；每新增一类都要跨 3 仓联动改动 |
| **TYPE-02** | `built_in_types/` 与 `types/` 双轨长期并存，且同符号输出不同 Schema 键与校验规则（`RecordId` 分裂） | UI / Records / MCP | **高** | 下游全链路 `airalogy_type \|\| airalogy_built_in_type` 分支；Platform 枚举残留 `ileId` 拼写错误 |
| **TYPE-03** | `types/registry.py` 半插件化：`ui_kind` 无契约、`load_plugins=False`、复杂类型 `preview={"kind":"skip"}` | UI / UX / MCP | **高** | 第三方/领域类型无法自带渲染器、异步选择器或 MCP 序列化器；`protocol.toml` 无 UI 依赖声明 |
| **TYPE-04** | `DNASequence`、`CodeStr` 等内建类型迫使 `@airalogy/aimd-recorder` 强绑重型 UI 运行时 | UI / 构建性能 / UX | **极高** | Vue 3 组件库直接将 `react` + `react-dom` + `seqviz` + `monaco-editor` 写进 `dependencies`；Platform 构建需 6 GB 堆内存 |
| **COMP-01** | `AssignerBase.export_dependency_graph_to_dict()` 未对 `set` 排序（**`BUG-001`**） | Compute / MCP 发布 | **阻塞** | 任何含 ≥2 依赖字段的 Python `@assigner` 在 MCP `execute_operation` 触发 `409 protocol_validation_changed_preview_again` |
| **COMP-02** | `AssignerBase` 全局可变类状态 + `__init_subclass__` 窃取清零 + `DefaultAssigner` 全局单例 | Compute / Executor | **高** | 同进程无法安全隔离多 Protocol，倒逼子进程/容器隔离并直接放大 `BUG-001` |
| **COMP-03** | 三套 Assigner 运行时割裂，Client JS 解析/沙箱在 3 个仓库重复实现且 Python 端仅靠 6 条正则 | Compute / 安全 / 维护 | **高** | 解析规则极易漂移；无输入/输出类型校验、无异步/超时契约、无声明式运行依赖，迫使执行器镜像硬编码 12 个重包 |
| **REC-01** | `record/schema.py` 完全跳过 `data.step` / `data.check` 校验且不校 Assigner 一致性 | Records / 数据完整性 | **高** | 未知步骤 ID、缺失检查项、篡改的计算结果均可通过 SDK 校验 |
| **REC-02** | `record/hash.py` 使用 SHA-1，且 `record/schema.py` 对非 40 位 hex 的 `metadata.sha1` 静默跳过校验 | Records / 完整性审计 | **高** | 写入任意非 40 位十六进制字符串（如 `"corrupted"`）可绕过哈希比对 |
| **REC-03** | `markdown/model_sync.py` 仅校验 `str/int/float/bool`，并在进程内无沙箱 `exec_module` 且篡改全局 `sys.path` | Records / 安全 / 校验 | **高** | 所有 46+ 内建类型与 `var_table` 类型漂移静默放行；校验阶段即可执行不可信 `model.py` 代码 |
| **REC-04** | `schema_compatibility.py` 忽略 `airalogy_type` / `file_extension` 且不展开 `$defs` | Records / 版本演进 | **高** | `FileIdPNG` 改 `FileIdCSV` 或删除 `$defs` 子字段被误判为 `compatible (patch)` |
| **REC-05** | 核心解析器硬塞 1,678 行 `quiz.py` + 985 行 `grading.py` + 500 行 `workflow.py` 与封闭 `ProtocolKind` | 协议演进 / 平台耦合 | **中** | 核心 SDK 日益臃肿；平台业务概念（`meeting`、资源库、评分题）持续反灌核心层 |

---

## 2. 类型系统与“半插件化”注册表问题 → 对下游 UI / UX / 维护的级联冲击

### 2.1 `types/` 硬编码 46+ 跨领域类型与核心源码失洁

在 `airalogy 0.19.0` 中，[types/__init__.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/__init__.py#L11-L159) 通过顶层循环一次性硬注册了超过 **46 个**横跨完全不同领域的内置类型，全部绑定在核心 SDK 的发布周期内：

- **特定国家/地区人口学枚举**（[types/chinese.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/chinese.py#L5-L162)，162 行）：`ChineseEthnicGroup`（`L5`）、`ChineseProvinceLevelRegion`（`L71`）、`ChineseGender`（`L119`）、`ChineseMaritalStatus`（`L131`）、`ChineseEducationLevel`（`L146`）。
- **垂直生物医学结构**（[types/blood.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/blood.py#L1-L31)、[types/atcg.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/atcg.py#L1-L60)、[types/dna.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/dna.py#L1-L291)）：`DNASequence` 甚至将**前端编辑器的展示色值**直接写进了后端 Python 数据模型——[types/dna.py#L147-L151](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/dna.py#L147-L151) 显式定义了 `color: str | None = Field(description="Optional hex color used by the frontend editor.")`，这是典型的“UI 关注点反向渗透核心数据模型”。
- **按后缀名平铺的 17 个文件类型**（[types/file.py#L26-L58](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/file.py#L26-L58)）：`FileIdPNG`、`FileIdJPG`、`FileIdSVG`、`FileIdWEBP`、`FileIdTIFF`、`FileIdMP4`、`FileIdMP3`、`FileIdAIMD`、`FileIdMD`、`FileIdTXT`、`FileIdCSV`、`FileIdJSON`、`FileIdDOCX`、`FileIdXLSX`、`FileIdPPTX`、`FileIdPDF`、`FileIdDNA`。任何实验室要加 `.fastq`、`.h5ad`、`.tif` 或 `.ab1`，都必须修改核心 SDK 并重发版本。
- **按语言平铺的 7 个代码字符串类型**（[types/code_str.py#L64-L70](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/code_str.py#L64-L70)）：`CodeStr`、`PyStr`、`JsStr`、`TsStr`、`JsonStr`、`YamlStr`、`TomlStr`，其 docstring（[types/code_str.py#L37](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/code_str.py#L37)）直接耦合前端渲染预期（`so the Airalogy UI can render the correct editor widget`）。
- **宿主平台强耦合引用与观测类型**：[types/entity_ref.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/entity_ref.py#L1-L75)、[types/resource_ref.py#L17-L60](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/resource_ref.py#L17-L60)（显式注释 `Stable reference to a Platform-managed resource`，示例 `source="airalogy-platform"`）、[types/observation.py#L13-L89](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/observation.py#L13-L89)。

由于类型清单全靠人工在单文件中累加，[types/__init__.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/__init__.py) 自身已经出现明显的拷贝粘贴重复：
- `ResourceRef` 在 `__all__`（[L17-L18](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/__init__.py#L17-L18)）、`import`（[L97-L98](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/__init__.py#L97-L98)）和 `register_airalogy_type` 描述符元组（[L115-L116](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/__init__.py#L115-L116)）中连续重复了两次；
- `RecordId` 在 `__all__` 中同时出现在 [L29](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/__init__.py#L29) 和 [L61](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/__init__.py#L61)。

### 2.2 `built_in_types/` 与 `types/` 双轨负债及 `RecordId` 语义分裂

[built_in_types/__init__.py#L1-L51](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/built_in_types/__init__.py#L1-L51) 虽已标注 `Deprecated`，但不仅未退役，反而与 `airalogy.types` 产生了**同符号、不同 Schema 键、甚至不同线缆格式（wire format）的分裂**：

1. **JSON Schema 元数据键双轨**：
   - [built_in_types/file.py#L19-L22](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/built_in_types/file.py#L19-L22) 输出 `"airalogy_built_in_type": "FileId"`；
   - [types/file.py#L19-L22](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/file.py#L19-L22) 输出 `"airalogy_type": "FileId"`。
   - 相同分裂也存在于 `aimd.py`、`code_str.py`、`current_time.py`、`ignore.py`、`user_name.py`。
2. **`RecordId` 同名不同格式与校验严格度**：
   - 旧命名空间 [built_in_types/__init__.py#L18](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/built_in_types/__init__.py#L18) 导出的 [models/record.py#L10-L19](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/models/record.py#L10-L19) 将 `RecordId` 定义为**无正则校验的普通 `str`**，示例格式为 `airalogy.id.record.<uuid>`（无 `.v.<n>`），输出 `"airalogy_built_in_type": "RecordId"`；
   - 新命名空间 [types/__init__.py#L100](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/__init__.py#L100) 导出的 [types/protocol.py#L151-L217](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/protocol.py#L151-L217) 则将 `RecordId` 定义为**强校验子类**，强制匹配 `^airalogy\.id\.record\.([uuid])\.v\.(\d+)$` 且 `version >= 1`，输出 `"airalogy_type": "RecordId"`。
3. **直接传染至下游代码库与严重漂移**：
   - Platform 前端多处被迫手写双键兼容：[apps/web/src/components/custom/aimd/composables/useInputProps.ts#L33-L35](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/web/src/components/custom/aimd/composables/useInputProps.ts#L33-L35)、[#L365-L370](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/web/src/components/custom/aimd/composables/useInputProps.ts#L365-L370)，以及 [apps/web/src/views/project-protocols/modules/protocol/helpers/parseFieldStructure.ts#L821-L824](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/web/src/views/project-protocols/modules/protocol/helpers/parseFieldStructure.ts#L821-L824)；
   - Platform 后端 MCP 过滤逻辑同样双键硬编码：[apps/api/app/services/external_access.py#L533-L534](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/api/app/services/external_access.py#L533-L534)、[#L573-L574](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/api/app/services/external_access.py#L573-L574)；
   - Platform 共享类型枚举 [packages/shared/src/enum/airalogy.ts#L1-L9](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/packages/shared/src/enum/airalogy.ts#L1-L9) 至今只定义了 6 个历史类型，且第 7 行甚至留有字面拼写错误 **`ileId = "FileId"`**（缺失首字母 `F`），足见跨仓库手工同步类型清单已经失控。

### 2.3 `types/registry.py` 的“半插件化”瓶颈

`airalogy 0.19.0` 引入了 [types/registry.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/registry.py#L16-L315)（315 行），通过 `PLUGIN_ENTRY_POINT_GROUP = "airalogy.types"`（[L16](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/registry.py#L16)）和 `discover_airalogy_type_plugins()`（[L193-L217](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/registry.py#L193-L217)）尝试开放第三方类型注册。但这一机制目前停留在**仅解决 Python `import` 代码生成**的“半插件化”阶段（见 [markdown/model_generator.py#L79-L135](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/markdown/model_generator.py#L79-L135)），存在四个结构性缺口：

1. **`ui_kind` 是无契约自由字符串**：[AiralogyTypeDescriptor](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/registry.py#L29-L55) 仅携带 `ui_kind: str | None = None`（[L42](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/registry.py#L42)），既没有前端 Widget 包名/版本要求，也没有降级渲染（fallback）规范，前端只能靠字符串 `switch/if` 猜组件。
2. **跨端元数据导出默认关闭插件且仅支持标量**：[export_airalogy_type_metadata(*, load_plugins: bool = False)](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/registry.py#L263-L315) 默认不加载外部插件（`load_plugins=False`），且只导出 `enum`、`title`、`description` 与标量 `preview_examples`；凡非标量类型（`DNASequence`、`ResourceRef`、`Observation`、`FileId*`）统一输出 `metadata["preview"] = {"kind": "skip"}`（[L307-L308](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/registry.py#L307-L308)）。
3. **缺少 `protocol.toml` 声明式依赖**：一份 AIMD Protocol 无法在 `protocol.toml` 中声明“我依赖哪些类型插件、对应前端渲染插件版本、以及宿主能力（如库存查询或文件存储）”，导致 Protocol 跨宿主迁移时出现“本地能解析、平台渲染成白框或 MCP 报 422”的隐式失配。
4. **缺少跨环节能力声明**：注册表未定义某个类型是否支持 CSV 扁平化、MCP 读写序列化、Diff 可视化或 PDF 打印渲染，迫使下游每个消费方重新手写类型白名单。

### 2.4 典型案例拆解：核心内置类型如何引爆下游 UI 与构建链

| 核心 SDK 类型 | `airalogy 0.19.0` 体积 | 下游 `airalogy/aimd` & `airalogy-platform` 级联代价 |
| :--- | :--- | :--- |
| **`DNASequence`** | [types/dna.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/dna.py#L1-L291)（291 行） | 在 `@airalogy/aimd-recorder` 中膨胀为 **8 个专有文件、共 2,602 行** Vue/TS 代码（[AimdDnaSequenceField.vue](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/src/components/AimdDnaSequenceField.vue) 983 行、[DnaAnnotationEditor.vue](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/src/components/DnaAnnotationEditor.vue) 477 行、[useDnaSequence.ts](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/src/composables/useDnaSequence.ts) 400 行、[useDnaSequenceField.ts](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/src/composables/useDnaSequenceField.ts) 316 行、[DnaSequenceViewer.vue](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/src/components/DnaSequenceViewer.vue) 162 行、[AimdSeqVizViewer.vue](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/src/components/AimdSeqVizViewer.vue) 122 行、[DnaSequenceToolbar.vue](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/src/components/DnaSequenceToolbar.vue) 98 行、[DnaSequenceEditor.vue](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/src/components/DnaSequenceEditor.vue) 44 行），并在 [type-plugins.ts#L7-L90](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/src/type-plugins.ts#L7-L90) 与 [index.ts#L14](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/src/index.ts#L14) 硬编码导出。**更极端的是**：一个 Vue 3 组件库（`vue: ^3.5.17`）为了渲染这一单个分子生物学类型，在 [packages/aimd-recorder/package.json#L61-L70](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/package.json#L61-L70) 中将 **`react: ^19.2.4`、`react-dom: ^19.2.4`、`seqviz: ^3.10.18`** 直接列为必装运行时 `dependencies`（非可选插件/peerDependencies）！ |
| **`CodeStr` 家族（7 种）** | [types/code_str.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/code_str.py#L64-L70)（70 行） | 迫使 `@airalogy/aimd-recorder` 引入 [AimdCodeField.vue](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/src/components/AimdCodeField.vue)（228 行）、[monaco-code.ts](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/src/monaco-code.ts)（75 行）、[code-types.ts](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/src/code-types.ts)（94 行）并将 **`monaco-editor: ^0.52.2`** 与 **`@milkdown/kit: ^7.18.0`** 一起写死进 [package.json#L65-L66](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/package.json#L65-L66)；传导至下游 `airalogy-platform`（[apps/web/package.json#L32-L35](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/web/package.json#L32-L35)），直接将根构建脚本堆内存需求推高到 **6 GB**（[package.json#L40](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/package.json#L40)：`NODE_OPTIONS=--max-old-space-size=6144`）。 |
| **`FileId*` 家族（17 种）** | [types/file.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/file.py#L26-L58)（58 行） | 涵盖图像（PNG/JPG/SVG/WEBP/TIFF）、音视频（MP4/MP3）、Office（DOCX/XLSX/PPTX/PDF）、文本/数据（AIMD/MD/TXT/CSV/JSON）与生物序列文件（DNA），前端必须分别处理上传校验、缩略图、只读内联预览、大文件下载与离线打包（见 [record_exports.py#L250-L264](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/api/app/services/record_exports.py#L250-L264)）。 |
| **`ResourceRef` / `Observation`** | [resource_ref.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/resource_ref.py#L17-L60)、[observation.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/observation.py#L13-L89) | 表面上是 SDK 内建类型，实际隐式依赖宿主平台的库存/设备权限搜索接口与批次/预约联动；一旦离开 Platform（例如在独立 `aimd-recorder` 或 MCP 客户端），既无法选择又无法通过 MCP 写入（见 4.5 节）。 |

同时，由于核心类型与 UI 演进缺乏统一插件边界，`airalogy-platform@v0.6.0` 前端至今仍并存着**两套历史表单与输入映射实现**（还未算上 `@airalogy/aimd-recorder` 本身）：
- 一套在 `apps/web/src/components/custom/aimd/`（[aimd-input.vue](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/web/src/components/custom/aimd/components/aimd-input.vue) 125 行、[useInputProps.ts](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/web/src/components/custom/aimd/composables/useInputProps.ts) 445 行），其中 [useInputProps.ts#L88-L108](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/web/src/components/custom/aimd/composables/useInputProps.ts#L88-L108) 不得不手写 `localTextValue` / `isTyping` 防抖缓冲来对抗外部响应式状态（如 Assigner 回填）打断用户输入、吞字的问题；
- 另一套在 `apps/web/src/views/project-protocols/modules/protocol/`（[form-item-input.vue](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/web/src/views/project-protocols/modules/protocol/components/form-item-input.vue) 101 行、[useInputProps.ts](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/web/src/views/project-protocols/modules/protocol/composables/useInputProps.ts) 242 行、[parseFieldStructure.ts](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/web/src/views/project-protocols/modules/protocol/helpers/parseFieldStructure.ts) 952 行、[protocol-add-record-form.vue](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/web/src/views/project-protocols/modules/protocol/protocol-add-record-form.vue) **1,899 行**）。

### 2.5 每新增 1 个核心内置类型的三维爆炸压力

在当前架构下，向 `airalogy/types/` 新增一个领域类型绝不是“写一个 Pydantic 类”那么简单，而会触发以下三维乘数压力：

| 压力维度 | 具体传导成本 | 根因 |
| :--- | :--- | :--- |
| **后期维护压力** | 需 6 处跨仓锁步变更：`airalogy/types` → `schema_compatibility` → `@airalogy/aimd-*` 四包 → Platform 两套表单栈 → Platform `record_exports` → MCP `external_access` 白名单。缺任一环即产生漂移（如 `BuiltInType.ileId`）。 | 类型元数据、序列化与 UI 映射分散在 3 个仓库、无单一插件包边界 |
| **UI 设计压力** | 每个类型至少需要适配 **6–8 种视觉语境**：标准表单录入、Assigner 只读/加载/报错态、`var_table` / `subvars` 窄表格单元格、只读报告/打印、历史版本 Diff、以及 17 种 `FileId*` 各自预览器 + 主题/响应式适配。例如将 `DNASequence` 或 `CodeStr` 放进 `var_table` 单元格几乎无法优雅排版。 | 未区分“核心原语”与“富编辑器插件”，也未定义紧凑态（compact cell）/完整态（full editor）/摘要态（summary）三态 UI 协议 |
| **交互压力** | `ResourceRef`/`EntityRef`/`RecordId` 涉及异步远程搜索与权限裁剪；`DNASequence`/Monaco 涉及重型交互与焦点抢占；`auto`/`auto_first`/`manual` Assigner 回写与用户高频打字竞态（已被迫在 `useInputProps.ts#L88-L108` 打补丁）。 | 核心类型语义与宿主异步数据源、前端状态机强纠缠，缺乏标准化的 Host Data Provider / Async Picker 接口 |

---

## 3. Assigner 与计算执行层问题 → 对下游 Compute / Executor / MCP 的冲击

### 3.1 `BUG-001`（已复现且 `main` 仍未修复）：无序 `set` 导致下游 MCP 协议发布间歇性 409

在 [assigner/assigner_base.py#L197-L224](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/assigner/assigner_base.py#L197-L224) 中，`export_dependency_graph_to_dict()` 直接遍历未排序的 `dict[str, set[str]]`：

```python
# airalogy/assigner/assigner_base.py L220-L224
edges = []
for target, sources in graph.items():
    for source in sources:
        edges.append((source, target))
return {"nodes": nodes, "edges": edges}
```

极具讽刺意味的是，紧邻其下方的 `export_dependency_graph_to_mermaid()`（[assigner/assigner_base.py#L241-L251](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/assigner/assigner_base.py#L241-L251)）明确调用了 `sorted(graph.keys())` 与 `sorted(graph[target])` 来保证确定性输出，却唯独遗漏了供程序/平台消费的 `export_dependency_graph_to_dict()`。

**对下游 `airalogy-platform@v0.6.0` 的致命级联后果**：
1. Platform MCP 预览接口 [external_protocols.py#L195](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/api/app/services/external_protocols.py#L195) 在第一次隔离执行器进程中解析协议并计算 `payload["validated_info_digest"] = boundary.digest(info)`（其中 `info` 包含 `assigner_graph` 的 `edges` 列表）；
2. 人工审批后，执行接口 [external_protocols.py#L308-L311](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/api/app/services/external_protocols.py#L308-L311) 在**另一个全新 Python 子进程**（拥有不同的随机 `PYTHONHASHSEED`）中再次解析同一份协议源码，并比对 `boundary.digest(info) != info_digest`；
3. 只要一个 Python `@assigner` 的 `dependent_fields` ≥ 2 个，两次子进程的 `set` 迭代顺序就极大概率不同（实测 5 个依赖字段的 PCR 协议，两进程撞出相同顺序的概率低于 $1/5! \approx 0.83\%$），直接触发 **`409 protocol_validation_changed_preview_again`**，彻底阻断 MCP 协议发布闭环。

### 3.2 `AssignerBase` 全局可变类状态：破坏多协议同进程隔离

在 [assigner/assigner_base.py#L34-L48](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/assigner/assigner_base.py#L34-L48) 与 [#L340-L366](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/assigner/assigner_base.py#L340-L366) 中，Assigner 的注册机制严重依赖**全局可变类属性**：

- 类定义阶段，`@AssignerBase.assigner(...)` 把字段元数据写入基类 `AssignerBase` 的共享字典；随后 `__init_subclass__`（[L40-L47](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/assigner/assigner_base.py#L40-L47)）在锁内把基类字典整体“挪走”给子类并将 `AssignerBase` 清零；
- 独立函数写法 `@assigner(...)`（[L356-L360](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/assigner/assigner_base.py#L356-L360)）则直接把所有独立 assigner 混写进进程级全局单例 `DefaultAssigner`。

**对下游架构的连锁影响**：
- 同一个 Python 进程中无法并发或先后安全加载两份协议的 `assigner.py`（后加载的独立 `@assigner` 会直接污染前一份协议的 `DefaultAssigner.assigned_info` 与 `dependency_graph`）；
- 下游 `airalogy-platform` 即使在受信任环境或只读元数据提取场景，也被迫为每个协议拉起独立的子进程 / Docker 隔离执行器（`AiralogyEngine`，见 [apps/api/app/libs/protocol_agent.py#L17](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/api/app/libs/protocol_agent.py#L17)），显著抬高冷启动延迟与运维复杂度，并且正是这种“每次校验拉新进程”的设计让 3.1 节的 `BUG-001` 成为 100% 可稳定撞上的生产故障。

### 3.3 三套 Assigner 割裂与跨三仓重复的 Client JS 解析/正则沙箱

在 `airalogy 0.19.0` 体系下，Assigner 已分化出服务器端 Python（`assigner.py`）、内联客户端 JS（AIMD 代码块 `assigner runtime=client`）与工作流 Assigner（`workflow_assigner`）三类形态，却没有单一可复用的 IR / AST 规格，导致**同一套 Client Assigner 语法在三个仓库重复实现**：

1. **`airalogy 0.19.0`（Python 端）**：[assigner/graph.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/assigner/graph.py#L10-L39)（702 行）用手工字符扫描解析 JS 代码块，并用 **6 条正则表达式**（`CLIENT_ASSIGNER_FORBIDDEN_PATTERNS`，[L10-L39](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/assigner/graph.py#L10-L39)）校验安全边界（禁止 `window`/`eval`/`=>`/`for`/`while`/`Date` 等）。正则层面既易出现字符串/注释误报，也难以防范 JS 语义级绕过（例如字符串拼接属性访问 `obj["con" + "structor"]`）。
2. **`airalogy/aimd`（TypeScript / 浏览器端）**：[packages/aimd-core/src/parser/client-assigner-syntax.ts](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-core/src/parser/client-assigner-syntax.ts)（628 行）另写一套客户端语法解析器，[packages/aimd-recorder/src/client-assigner.ts](https://github.com/airalogy/aimd/blob/fe0d15f8317faa20c2133fb845b70bf0208dbadb/packages/aimd-recorder/src/client-assigner.ts)（313 行）负责浏览器端执行。
3. **`airalogy-platform@v0.6.0`（宿主拼装层）**：[apps/api/protocol_assigners.py](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/api/protocol_assigners.py#L11-L63)（63 行）与 [apps/api/app/libs/protocol_agent.py#L388-L394](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/api/app/libs/protocol_agent.py#L388-L394) 不得不在执行器返回后再把 client assigner 静态合并回 `data["assigners"]` 和 `data["assigner_graph"]`，手工重写了表列引用（`parts = field.split(".")`）和 `$ref` 解引用逻辑。

### 3.4 薄弱的执行契约与下游“全局重包镜像”依赖膨胀

审视 [assigner/assigner_base.py#L85-L140](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/assigner/assigner_base.py#L85-L140) 中的装饰器包装逻辑，可以看到运行契约存在多项缺失：
- **无类型校验**：只检查 `dependent_data` 是 `dict` 且 key 存在（[L87-L102](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/assigner/assigner_base.py#L87-L102)），以及返回值包含所有 `assigned_fields` 键（[L128-L138](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/assigner/assigner_base.py#L128-L138)），**从不用 `VarModel` 校验输入与输出字段值类型**——Assigner 返回错误类型的值直到最终提交整条 Record 时才炸裂；
- **纯同步、无取消/超时/进度流**：仅支持同步 `def` 函数，无法原生表达 LLM / 生信计算所需的 `async`、流式进度回调或取消令牌；
- **无声明式协议运行依赖**：`protocol.toml` 不承载每协议独立的 Python 依赖或运行插件声明。结果下游 `airalogy-platform@v0.6.0` 只能把 **12 个重型科学计算与 LLM 套件**硬编码进全局执行器镜像 [apps/api/protocol_requirements.txt#L1-L14](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/api/protocol_requirements.txt#L1-L14)（`airalogy[markitdown]==0.19.0`、`biopython`、`pillow`、`openai`、`numpy`、`pandas`、`matplotlib`、`scipy`、`langgraph`、`langchain`、`langchain-openai`、`dashscope`），即使一个只做加减法的简单协议也要背负整套重型镜像，同时又不满足需要 `rdkit`/`scanpy`/`torch` 的实验协议。

---

## 4. Record 校验、Schema 同步与解析器膨胀 → 对下游 Records / Import / Export / MCP 的冲击

### 4.1 Record 校验不完整：完全跳过 `data.step`、`data.check` 与 Assigner 一致性

在 [record/schema.py#L310-L366](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/record/schema.py#L310-L366) 中，`_validate_record_against_protocol()` 仅做了三件事：
1. 比对 `metadata.protocol_id` 与 `protocol_version`（[L322-L334](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/record/schema.py#L322-L334)）；
2. 用 `VarModel` 校验 `data.var`（[L336-L350](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/record/schema.py#L336-L350)）；
3. 校验 `data.quiz`（[L352-L364](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/record/schema.py#L352-L364)）。

而 AIMD Record 的另外两个一等公民分段——**`data.step` 与 `data.check`**——仅在基础结构检查中确认“存在时是 `dict`”（[record/schema.py#L285-L288](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/record/schema.py#L285-L288)），**从未对照 `parsed_aimd["templates"]["step"]` / `["check"]` 校验步骤 ID 合法性、必检项是否完成或内部结构是否正确**；同时也不校验 Assigner 派生的计算字段是否与依赖输入一致。这意味着离线导入或外部脚本构造的 Record 可以携带伪造的 `step_nonexistent: {"checked": "yes"}` 或与公式矛盾的计算值，仍能顺利通过 `airalogy` 官方校验器。

### 4.2 SHA-1 过时摘要与 `metadata.sha1` 静默跳过漏洞

- [record/hash.py#L5-L22](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/record/hash.py#L5-L22) 仍使用已淘汰的 `hashlib.sha1`（[L22](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/record/hash.py#L22)）作为科研记录数据摘要（而下游 Platform 导出归档 [record_exports.py#L539-L548](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/api/app/services/record_exports.py#L539-L548) 已改用 SHA-256，形成上下游摘要算法割裂）。
- 更危险的是 [record/schema.py#L265-L274](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/record/schema.py#L265-L274) 的条件分支：

```python
# airalogy/record/schema.py L265-L274
sha1 = metadata.get("sha1")
if sha1 is not None:
    if not isinstance(sha1, str) or not sha1:
        issues.append(f"{label} metadata.sha1 must be a non-empty string when present.")
    elif _SHA1_RE.fullmatch(sha1):
        actual_sha1 = get_data_sha1(record)
        if sha1 != actual_sha1:
            issues.append(...)
```

此处**缺失了 `else` 分支**：只要 `metadata.sha1` 是一个非空、但**不匹配 40 位十六进制正则**的字符串（例如 `"corrupted"`、`"sha256:abc..."` 或被截断的 39 位哈希），校验器不会报错，而是**静默跳过完整性核验并放行**！

### 4.3 `model_sync.py` 仅校验 4 种基础类型 + 进程内无沙箱代码执行

1. **形同虚设的类型同步检查**：[markdown/model_sync.py#L89-L124](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/markdown/model_sync.py#L89-L124) 中的 `_find_var_model_type_mismatches()` 仅检查 `{"str", "int", "float", "bool"}` 四种原生类型（[L93-L98](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/markdown/model_sync.py#L93-L98)）；遇到所有 `var_table` 直接 `continue`（[L104-L105](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/markdown/model_sync.py#L104-L105)），遇到所有 46+ Airalogy 内置类型与 `Optional`/`list`/`Decimal` 等泛型也因 `expected_type is None` 直接 `continue`（[L110-L112](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/markdown/model_sync.py#L110-L112)）。因此 `protocol.aimd` 声明 `DNASequence` 或 `FileIdPNG`，而 `model.py` 错写成 `int` 或 `str`，可以毫无报错地通过 `validate_var_model_compatible_with_aimd_vars`。
2. **校验阶段即执行不可信代码并污染全局 `sys.path`**：[record/schema.py#L445-L459](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/record/schema.py#L445-L459) 在加载协议校验上下文时，先对生成代码直接 `exec(compile(...))`，再调用 [markdown/model_sync.py#L73-L86](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/markdown/model_sync.py#L73-L86) 的 `_load_module_from_path()`：不仅**无任何沙箱隔离直接 `spec.loader.exec_module(module)`**（校验一份来自第三方的 Protocol 目录即可触发任意 Python 代码执行），还直接执行 `sys.path.insert(0, str(path.parent))` / `sys.path.pop(0)`，在多线程宿主服务中存在竞态与全局导入路径污染风险。

### 4.4 `schema_compatibility.py` 的领域语义与 `$defs` 盲区

`airalogy-platform@v0.6.0` 在 MCP 发布预览（[external_protocols.py#L208](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/api/app/services/external_protocols.py#L208)）中依赖 SDK 提供的 [schema_compatibility.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/schema_compatibility.py#L1-L285) 自动判断 Protocol 升级是 `compatible` 还是 `breaking` 并给出 SemVer 建议。但该模块存在两个关键盲区：

1. **忽略所有 Airalogy 类型扩展关键字**：`_CONSTRAINT_KEYS`（[L12-L27](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/schema_compatibility.py#L12-L27)）只检查标准 JSON Schema 约束，完全不比较 `airalogy_type`、`airalogy_built_in_type`、`file_extension`、`language`。由于 `FileIdPNG`、`FileIdCSV`、`PyStr`、`UserName`、`AiralogyMarkdown` 在 JSON Schema 顶层全都是 `"type": "string"`，**将一个字段从 `FileIdPNG` 改成 `FileIdCSV` 或 `PyStr`，会被误判为 `compatible`（建议 `patch`）**，进而破坏下游历史 Record 的文件预览与导出解析！
2. **不展开比较 `$defs`**：`_type_signature()`（[L64-L75](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/schema_compatibility.py#L64-L75)）只返回 `("$ref", schema["$ref"])`，而 `_compare_schema_node()` 从不递归解析或对比根对象中的 `$defs`。只要 `var_table` 子模型或嵌套 Pydantic 模型类名没变，即使在内部删除必填列或改变列类型，兼容性检查依然可能将其判为无变更（`compatible` / `patch`）。

### 4.5 核心解析器与 `ProtocolKind` 业务膨胀

`airalogy 0.19.0` 核心包内直接堆叠了大量高度特化的业务模块：
- **题库与自动评分系统内嵌在核心协议 SDK**：[markdown/parser/quiz.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/markdown/parser/quiz.py) 高达 **1,678 行**（是核心变量解析器 [markdown/parser/var.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/markdown/parser/var.py) 583 行的近 3 倍），配套的 [record/grading.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/record/grading.py) 又占 **985 行**；
- **工作流语法内嵌**：[markdown/parser/workflow.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/markdown/parser/workflow.py) 占 **500 行**；
- **封闭式 `ProtocolKind` 硬编码**：[protocol_contract.py#L12-L15](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/protocol_contract.py#L12-L15) 与 [#L58-L86](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/protocol_contract.py#L58-L86) 将协议类型写死为仅有的两个枚举值（`experiment` / `resource_definition`），并用正则 `_RESOURCE_REF_PATTERN`（[L70-L72](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/protocol_contract.py#L70-L72)）和禁用字段集合 `RESOURCE_DEFINITION_FORBIDDEN_FIELDS`（[L58-L68](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/protocol_contract.py#L58-L68)）校验资源定义协议；同时 [record/schema.py#L485-L486](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/record/schema.py#L485-L486) 又复制了一份 `if protocol_kind in {"experiment", "resource_definition"}:`。这种封闭累加模式直接导致平台侧不断新增 `Meetings`、`Materials`、`Scenario workbench`、`Workflows` 等并行实体，却无法以统一的“Protocol Kind 插件”机制收敛。

### 4.6 对下游 MCP 与外部 Record 读写的反噬

正因为 `airalogy 0.19.0` 的 46+ 内置类型没有声明“可便携序列化 / 可外部写入 / 权限安全边界”的统一能力契约，下游 `airalogy-platform@v0.6.0` 的 MCP 接入层 [apps/api/app/services/external_access.py#L523-L590](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/api/app/services/external_access.py#L523-L590) 不得不采取最保守的**一刀切拒绝策略**：
- `scalar_field()`（[L523-L561](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/api/app/services/external_access.py#L523-L561)）与 `structured_field()`（[L564-L589](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/api/app/services/external_access.py#L564-L589)）只要在 JSON Schema 中检测到 `"$ref"`、`"airalogy_type"`、`"airalogy_built_in_type"` 或 `"contentMediaType"`，一律返回 `False`；
- 写入前调用 `require_writable_schema()`（[L753-L757](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/apps/api/app/services/external_access.py#L753-L757)），只要协议里包含**任意一个** `airalogy.types` 字段（哪怕仅仅是一个普通的 `UserName`、`CurrentTime`、`BloodType`、`ChineseGender` 或 `SnakeStr`！），整份 Protocol 就会在 MCP 写入/导入时直接失败并返回 **`422 restricted_or_complex_protocol_use_platform`**。

这形成了一个尖锐的生态悖论：**核心 SDK 极力推广 46+ 个 `airalogy.types` 内置类型，而官方 Platform 的 MCP Agent 闭环却把所有带 `airalogy_type` 标记的协议一并拒之门外。**

---

## 5. 分层重构建议（面向 `airalogy 0.20+ / 1.0` 的插件化演进）

建议按风险与投入分三阶段推进，先止血确定性 Bug 与安全/完整性漏洞，再收敛契约，最后实施真正的同构插件拆分：

### P0：立即止血（兼容 `0.19.x` Patch 发布，低风险高收益）

1. **修复 `BUG-001` 确定性图导出**：在 [assigner/assigner_base.py#L211-L224](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/assigner/assigner_base.py#L211-L224) 对 `graph.keys()` 和每个 `sources` 集合使用 `sorted(...)`（与同文件 `L241-L250` 的 Mermaid 导出保持一致），并补充跨不同 `PYTHONHASHSEED` 子进程的一致性单测。
2. **修复完整性与校验漏洞**：
   - 在 [record/schema.py#L269](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/record/schema.py#L269) 补齐 `else:` 分支，拒绝格式非法的 `metadata.sha1`，并规划迁移到可带算法前缀的 `sha256`；
   - 在 `_validate_record_against_protocol()`（[record/schema.py#L310-L366](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/record/schema.py#L310-L366)）补齐 `data.step` 与 `data.check` 的模板对照校验；
   - 在 [schema_compatibility.py#L12-L27](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/schema_compatibility.py#L12-L27) 将 `airalogy_type`/`file_extension`/`language` 纳入约束比对，并在比对前解析 `$defs`。
3. **清理低级漂移与重复**：删除 [types/__init__.py](https://github.com/airalogy/airalogy/blob/engine-image-v0.19.0/packages/pypi/airalogy/src/airalogy/types/__init__.py#L17-L18) 中重复的 `ResourceRef` 与 `RecordId`；统一 `models/record.py` 与 `types/protocol.py` 对 `RecordId` 的定义；修复 `airalogy-platform` [packages/shared/src/enum/airalogy.ts#L7](https://github.com/airalogy/airalogy-platform/blob/v0.6.0/packages/shared/src/enum/airalogy.ts#L7) 中的 `ileId` 拼写错误。

### P1：协议契约收敛（面向 `0.20`）

1. **收敛冗余类型族**：
   - 将 17 个 `FileId*` 收敛为参数化原语 `FileRef[Annotated[...]]` / `file_ref(accept=[".png", ".jpg"], max_size_mb=...)`，从根本上停止“每来一种后缀就改核心 SDK”；
   - 将 7 个 `CodeStr` 收敛为带 `language` 参数的单一标注类型；
   - 彻底规划 `airalogy.built_in_types` 废弃落日时间表，通过统一 Schema 规范化层消除下游 `airalogy_type || airalogy_built_in_type` 双轨判断。
2. **消除 `AssignerBase` 全局类状态**：改为显式 `AssignerRegistry` / 实例注册表（例如 `registry = AssignerRegistry(); @registry.assigner(...)`），支持同进程多协议安全隔离加载、对输入输出做可选 Pydantic 校验，并支持 `async def` 与超时/取消契约。
3. **建立“类型能力矩阵”与 `protocol.toml` 声明式依赖**：
   - 在 `AiralogyTypeDescriptor` 中增加标准能力字段（如 `portable_scalar: bool`、`mcp_writable: bool`、`ui_widget: {package, version, fallback}`、`host_capabilities: list[str]`），让下游 `external_access.py` 与前端依据声明而非硬编码白名单做能力决策；
   - 在 `protocol.toml` 中增加 `[requires]` 段声明协议所需的类型插件、UI 插件与 Python 运行时依赖，逐步解耦 `apps/api/protocol_requirements.txt` 的全量硬编码。
4. **修复 `model_sync.py` 的安全与覆盖盲区**：改为基于 AST 静态解析或受限子进程检查 `model.py`（不再在主进程无沙箱 `exec_module` 并修改 `sys.path`），并将类型比对覆盖至内置类型与 `var_table`。

### P2：真正的同构插件化拆分（面向 `1.0`）

1. **“薄内核 + 同构领域插件”架构**：
   - **`airalogy-core`（极薄内核）**：仅保留 AIMD 语法核心（`var` / `var_table` / `step` / `check`）、标准 JSON 原语、通用 `FileRef` / `EntityRef` 协议、纯接口型 `TypeRegistry`、`AssignerRegistry` 与标准化 Record 校验。
   - **领域同构插件包**（每个插件同时交付「Python Pydantic Schema + MCP/CSV Serializer + 独立前端 Widget npm 包 + 降级纯文本视图」）：
     - `airalogy-plugin-bio`：承载 `DNASequence`、`ATCG`、`FileIdDNA` 及独立的 `@airalogy/aimd-plugin-dna`（将 **2,602 行代码 + React 19 + SeqViz** 从 `@airalogy/aimd-recorder` 核心剥离为按需动态加载）；
     - `airalogy-plugin-code`：承载 `CodeStr` 及独立的 `@airalogy/aimd-plugin-monaco`（剥离 `monaco-editor`，解除下游 6 GB 前端构建内存负担）；
     - `airalogy-plugin-cn-demographics`：承载 `Chinese*` 人口学枚举；
     - `airalogy-plugin-quiz`：剥离核心中 1,678 行 `quiz.py` + 985 行 `grading.py`；
     - `airalogy-plugin-protocol-kinds`：将 `ProtocolKind` 从封闭 2 值枚举升级为可注册的协议形态插件（统一承载实验协议、资源定义、会议记录、工作流等扩展）。
2. **统一前端组件栈与单源 Client-Assigner 规范**：
   - Platform 废弃 `components/custom/aimd/` 与 `views/project-protocols/modules/protocol/` 两套历史表单栈，统一收敛到轻量化、插件化的 `@airalogy/aimd-recorder`，通过标准 `HostAdapter` 注入异步库存检索、文件上传与权限上下文；
   - 将 Client Assigner 改为受限表达式语言或单一 WASM/AST 规范，消除跨 `airalogy` / `aimd` / `airalogy-platform` 三份手工解析器的长期漂移与安全隐患。
