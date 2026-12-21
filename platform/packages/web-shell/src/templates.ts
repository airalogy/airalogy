export interface ProtocolTemplate {
  key: string;
  label: string;
  description: string;
  files: Record<string, string>;
}

export const PROTOCOL_TEMPLATES: ProtocolTemplate[] = [
  {
    key: "pcr_qc",
    label: "PCR Sample QC (NanoDrop ELN + Live Verdict)",
    description: "Clean AIMD 2.0 DNA spectrophotometry SOP with minimalist slots, fenced timer plugin, GFM QC sign-off, and live auto-verdict.",
    files: {
      "protocol.aimd": `# PCR Template DNA Quality Control (NanoDrop)

Quantify purified genomic or plasmid DNA concentration and verify **A260/A280** purity prior to downstream PCR amplification.

> **QC Acceptance Criteria**: Template DNA passes automated screening when concentration is \`>= 20 ng/uL\` and \`1.80 <= A260/A280 <= 2.00\`. Samples outside this range require ethanol precipitation or dilution before cycling.

## 1. Sample Registration {#step:register_sample}

Log sample tube {{sample_id}} from extraction batch {{batch_id}} before loading onto the pedestal.

## 2. Spectrophotometry & Automated Verdict {#step:measure_nanodrop}

Wipe upper and lower optical pedestals with nuclease-free water and lint-free tissue, equilibrate 1 uL sample, then record duplicate readings:

- DNA Concentration: {{conc_ng_ul}}
- Purity Ratio (A260/A280): {{a260_a280_ratio}}
- Live QC Verdict: {{qc_pass}}

\`\`\`airalogy.timer/countdown id="equilibration_timer"
label = "Pedestal Equilibration Timer"
default_target_seconds = 60
required = false
\`\`\`

## 3. QC Gate Sign-Off {#step:qc_signoff}

- [ ] Elution buffer blank baseline calibrated (< 0.02 Abs drift) before reading {#check:blank_calibrated required}
`,
      "protocol.toml": `[protocol]
id = "demo.pcr-sample-qc"
version = "1.0.0"
aimd_version = "2.0"
kind = "airalogy.core/experiment"
title = "PCR Sample QC (Live expr-v1)"
description = "Deterministically evaluates DNA sample concentration and A260/A280 QC pass/fail."

[fields.sample_id]
label = "Sample ID"

[fields.batch_id]
label = "Batch ID"

[fields.conc_ng_ul]
type = "decimal"
label = "DNA Concentration"

[fields.conc_ng_ul.params]
min = 0
unit = "ng/uL"

[fields.a260_a280_ratio]
type = "decimal"
label = "A260/A280"

[fields.a260_a280_ratio.params]
min = 0
max = 4

[fields.qc_pass]
type = "bool"
label = "QC Pass"

[fields.qc_pass.params]
role = "verdict"

[[assigners]]
id = "evaluate_qc_pass"
scope = "record"
trigger_mode = "auto_readonly"
outputs = ["qc_pass"]
runtime = "expr-v1"
expr = "conc_ng_ul >= 20 and (a260_a280_ratio >= 1.8 and a260_a280_ratio <= 2.0)"
`,
    },
  },
  {
    key: "pcr_reaction",
    label: "PCR Reaction Setup (GFM Table + FileRef + Row Worker)",
    description: "Benchtop master-mix SOP using native Markdown table, Tm-derived annealing temperature, 60-min timer plugin, and gel photo slot.",
    files: {
      "protocol.aimd": `# High-Fidelity PCR Reaction Setup

Prepare 25 uL PCR amplification reactions on ice with deterministic per-tube nuclease-free water calculation executed inside an isolated Python worker.

> **CRITICAL STEP**: Keep 2X High-Fidelity Master Mix and template tubes on a cold block (\`4 C\`). Always prepare a No-Template Control (**NTC**) as the final reaction tube to detect reagent contamination.

## 1. Master Reaction Parameters {#step:master_params}

Set target reaction volume {{total_reaction_volume_ul: decimal = 25}} with 2X Master Mix {{master_mix_2x_ul: decimal = 12.5}}. Given primer melting temperature {{primer_tm_c: decimal = 63}}, the suggested touchdown annealing temperature is {{annealing_temp_c: decimal}} (editable override allowed).

## 2. Per-Tube Reagent Pipetting Table {#step:pipetting_table}

Enter primer and template volumes per tube; **Water (uL)** is computed deterministically across 5 inputs upon commit:

| Sample ID {#sample_id} | Forward Primer (uL) {#primer_fwd_ul: decimal} | Reverse Primer (uL) {#primer_rev_ul: decimal} | Template DNA (uL) {#template_dna_ul: decimal} | Water (uL) {#water_ul: decimal} |
| --- | --- | --- | --- | --- |
{#table:reactions label="Reaction Tubes (uL)" min_rows=1 max_rows=96}

## 3. Thermal Cycling & Controls {#step:thermal_cycling}

Load sealed 8-strip PCR tubes into the thermal cycler (\`98 C 30s\` initial denaturation, \`30 cycles\`, \`72 C 2m\` final extension):

\`\`\`airalogy.timer/countdown id="cycling_timer"
label = "Thermal Cycling Timer"
default_target_seconds = 3600
required = false
\`\`\`

- [ ] No-template negative control (NTC) tube included and verified clear {#check:ntc_included required}

## 4. Agarose Gel Documentation {#step:gel_doc}

Capture the 1.2% TAE agarose gel image (SYBR Safe, 100V, 30 min) and attach the verified SHA-256 artifact below:

{{gel_image}}
`,
      "protocol.toml": `[protocol]
id = "demo.pcr-reaction-setup"
version = "1.0.0"
aimd_version = "2.0"
kind = "airalogy.core/experiment"
title = "PCR Reaction Setup (5-Dep Row Worker + FileRef)"

[requires]
capabilities = ["artifacts:read", "artifacts:write"]

[requires.runtime_profiles.default]
kind = "uv"
requires_python = ">=3.13,<3.14"
dependencies = []
network = "none"

[fields.total_reaction_volume_ul]
label = "Total Volume"

[fields.total_reaction_volume_ul.params]
unit = "uL"

[fields.master_mix_2x_ul]
label = "2X Master Mix"

[fields.master_mix_2x_ul.params]
unit = "uL"

[fields.primer_tm_c]
label = "Primer Tm"

[fields.primer_tm_c.params]
unit = "C"

[fields.annealing_temp_c]
label = "Annealing Temp"

[fields.annealing_temp_c.params]
unit = "C"

[fields.gel_image]
type = "file?"
label = "Agarose Gel Electrophoresis Image"

[fields.gel_image.params]
accept = ["image/png", "image/jpeg"]
max_bytes = 10485760

[fields.reactions.columns.water_ul.params]
min = 0
unit = "uL"

[[assigners]]
id = "suggest_annealing_temp"
scope = "record"
trigger_mode = "auto_initial"
allow_override = true
outputs = ["annealing_temp_c"]
runtime = "expr-v1"
expr = "primer_tm_c - 5"

[[assigners]]
id = "calc_nuclease_free_water"
scope = "row"
table_id = "reactions"
trigger_mode = "auto_readonly"
inputs = ["master_mix_2x_ul", "row.primer_fwd_ul", "row.primer_rev_ul", "row.template_dna_ul", "total_reaction_volume_ul"]
outputs = ["row.water_ul"]
runtime = "python-worker"
entrypoint = "assigners/pcr.py:calc_water"
profile = "default"
timeout_ms = 5000
memory_mb = 256
deterministic = true
cancellable = true
`,
      "assigners/pcr.py": `def calc_water(inputs):
    total = float(inputs["total_reaction_volume_ul"])
    mm = float(inputs["master_mix_2x_ul"])
    fwd = float(inputs["row.primer_fwd_ul"])
    rev = float(inputs["row.primer_rev_ul"])
    dna = float(inputs["row.template_dna_ul"])
    water = round(total - mm - fwd - rev - dna, 4)
    return {"row.water_ul": int(water) if water.is_integer() else water}
`,
    },
  },
  {
    key: "plasmid_cloning",
    label: "Plasmid Cloning (Bio DNA + Code + Third-Party pH)",
    description: "Multi-plugin AIMD 2.0 ELN using unified fenced plugin blocks for DNA map, Python QC script, calibrated pH meter, and timer.",
    files: {
      "protocol.aimd": `# Plasmid Assembly & Buffer Verification

Verify assembled circular construct sequence, attach automated validation script, and log calibrated ligation buffer pH using isomorphic Type Plugins.

> **Plugin Isolation Demo**: Toggle \`airalogy.bio\`, \`airalogy.code\`, or \`acme.example\` in **Plugins** — enabled plugins mount live Shadow DOM widgets here, while disabled plugins deterministically fall back to human-readable summaries without breaking historical records.

## 1. Construct Identity & Sequence Map {#step:construct_map}

Document plasmid construct {{construct_name}} and inspect its circular topology and feature annotations:

\`\`\`airalogy.bio/dna-sequence id="plasmid"
label = "Assembled Plasmid DNA"
allow_circular = true
max_length_bp = 50000
\`\`\`

## 2. Automated Sequence Verification Script {#step:qc_script_step}

Attach the static-checked Python QC helper used to verify expected insert length and restriction junctions:

\`\`\`airalogy.code/source-code id="qc_script"
label = "Sequence QC Script (Python)"
language = "python"
check_syntax = true
\`\`\`

## 3. Ligation Buffer pH Calibration Check {#step:buffer_check}

Confirm the Tris-HCl ligation buffer is measured on a 2-point calibrated Acme pH meter (\`6.0 <= pH <= 8.5\`):

\`\`\`acme.example/ph-reading id="buffer_ph"
label = "Ligation Buffer pH Reading"
min_ph = 6.0
max_ph = 8.5
require_calibrated = true
\`\`\`

## 4. Verification Sign-off {#step:verify_construct}

Inspect Sanger chromatogram trace across 5' and 3' assembly junctions and record verification duration:

\`\`\`airalogy.timer/countdown id="verify_timer"
label = "Verification Review Timer"
default_target_seconds = 300
required = false
\`\`\`

- [ ] Buffer pH calibrated within [6.0, 8.5] and electrode slope verified {#check:buffer_ok required}
`,
      "protocol.toml": `[protocol]
id = "lab.plasmid-cloning"
version = "1.0.0"
aimd_version = "2.0"
kind = "airalogy.core/experiment"
title = "Plasmid Cloning (Multi-Plugin ELN)"

[fields.construct_name]
label = "Construct Name"
`,
    },
  },
  {
    key: "all_plugin_showcase",
    label: "全插件综合科研测试方案 (All-Plugin Showcase SOP)",
    description:
      "Exercises every protocol plugin in one SOP: File/Entity/Record references, 5 Chinese Demographics fields, Bio plasmid map, Python Code, Calibrated pH, Timer, GFM table, live expr-v1 verdict, and all 6 Quiz question types.",
    files: {
      "protocol.aimd": `# 全插件综合样本质控与实验准入方案 (All-Plugin Showcase)

本综合方案用于一站式体验与验证 Airalogy 2.0 全部核心与第三阶段插件组件：涵盖**中文人口学（5 类字段）**、**实体/记录/文件引用**、**分装数据表**、**分子序列环形图谱（Bio）**、**静态校验代码（Code）**、**校准 pH 计读数**、**审计倒计时器（Timer）**、**实时公式判定**以及 **Quiz 全部 6 种题型与服务端自动评分**。

> **质控通过标准 (Live Verdict)**：当核酸浓度 \`>= 20 ng/uL\` 且纯度比值 \`1.80 <= A260/A280 <= 2.00\` 时，系统自动判定 **PASS**；在下方考核题中点击 **Check answer** 可实时调用服务端评分引擎校验得分。

## 1. 样本登记与中文人口学信息 {#step:cohort_demographics}

登记入组样本编号 {{sample_code}} 与样本基质类型 {{specimen_matrix}}，并录入分光光度计实测指标：

- 核酸浓度: {{dna_conc_ng_ul}}
- 纯度比值 (A260/A280): {{purity_260_280}}
- 自动质控判定: {{qc_verdict}}

请完成受试者标准中文人口学信息采集（自动编排为多列科学表单，支持分段胶囊与单触发器检索下拉）：

\`\`\`airalogy.cn-demographics/gender id="subject_gender"
{"label":"受试者性别 (Gender)","required":false,"default":"女"}
\`\`\`

\`\`\`airalogy.cn-demographics/marital-status id="subject_marital"
{"label":"婚姻状况 (Marital Status)","required":false,"default":"已婚"}
\`\`\`

\`\`\`airalogy.cn-demographics/education-level id="subject_education"
{"label":"文化程度 (Education Level)","required":false,"default":"博士"}
\`\`\`

\`\`\`airalogy.cn-demographics/ethnic-group id="subject_ethnic"
{"label":"民族 (56 民族检索)","required":false,"default":"汉族"}
\`\`\`

\`\`\`airalogy.cn-demographics/province-level-region id="subject_province"
{"label":"采样省级行政区 (34 省区市检索)","required":false,"default":"浙江"}
\`\`\`

## 2. 实体引用、前序记录溯源、分装表与原始附件 {#step:references_and_files}

关联上游标准方案实体、前序抽提质控记录及电泳/知情同意原始附件，确保跨记录数据链路完整可追溯：

{{cohort_entity}}

{{upstream_record}}

{{qc_gel_attachment}}

记录样本冻存分装管明细：

| 分装管编号 {#tube_code} | 分装体积 (uL) {#volume_ul: decimal} | 冻存位置 {#rack_slot} |
| --- | --- | --- |
{#table:aliquots label="样本冻存分装表 (Aliquots)" min_rows=1 max_rows=24}

## 3. 靶标质粒图谱、质控脚本、缓冲液 pH 与孵育计时 {#step:bio_code_instrument}

核对阳性对照环形构建体序列与功能元件注释（可在环形图谱上拖拽选区、缩放碱基或导出 GenBank \`.gb\`）：

\`\`\`airalogy.bio/dna-sequence id="reference_plasmid"
{"label":"阳性对照质粒图谱 (Circular DNA Map)","required":false,"params":{"allow_circular":true,"max_length_bp":50000},"default":{"type_uri":"airalogy.bio/dna-sequence","topology":"circular","sequence":"TAATACGACTCACTATAGGGAGACCACAACGGTTTCCCTCTAGAAATAATTTTGTTTAACTTTAAGAAGGAGATATACATATGGCTAGCATGACTGGTGGACAGCAAATGGGTCGCGGATCCGAATTCGAGCTCCGTCGACAAGCTTGCGGCCGCACTCGAGCACCACCACCACCACCACTGAGATCCGGCTGCTAACAAAGCCCGAAAGGAAGCTGAGTTGGCTGCTGCCACCGCTGAGCAATAACTAGC","annotations":[{"name":"T7 Promoter","start":1,"end":19,"strand":1,"feature_type":"promoter"},{"name":"RBS & Start","start":63,"end":83,"strand":1,"feature_type":"regulatory"},{"name":"Target Amplicon CDS","start":84,"end":164,"strand":1,"feature_type":"CDS"},{"name":"6xHis Tag","start":165,"end":182,"strand":1,"feature_type":"tag"}]}}
\`\`\`

附上用于核算扩增子 GC 含量与接头完整性的 Python 质控脚本（服务端 AST 静态语法校验）：

\`\`\`airalogy.code/source-code id="qc_python_script"
{"label":"序列与浓度复核脚本 (Python Source Code)","required":false,"params":{"language":"python","check_syntax":true}}
\`\`\`

测量 Tris-EDTA 洗脱缓冲液校准 pH 读数（合格范围 \`7.00 - 8.50\`）并记录裂解孵育倒计时：

::: grid cols=2
\`\`\`acme.example/ph-reading id="buffer_ph_check"
{"label":"Tris-EDTA 洗脱缓冲液校准 pH 读数","required":false,"params":{"min_ph":7.0,"max_ph":8.5,"require_calibrated":true},"default":{"type_uri":"acme.example/ph-reading","ph":8.02,"temp_c":24.5,"calibrated":true}}
\`\`\`

\`\`\`airalogy.timer/countdown id="incubation_timer"
{"label":"室温平衡与孵育审计计时器","required":false,"params":{"default_target_seconds":120}}
\`\`\`
:::

## 4. 实验操作准入考核 (Quiz 六大题型与自动评分) {#step:competency_quiz}

完成以下 6 类标准考核题（判断、单选、多选、填空、关键词简答、量表自评），点击每题下方 **Check answer** 即可即时验证自动评分：

\`\`\`airalogy.quiz/question id="quiz_tf"
{"label":"Q1 [判断题] 在使用 NanoDrop 测定样本前，必须先用同批次洗脱缓冲液完成空白基线校准（Blank < 0.02 Abs）。","required":false,"params":{"kind":"true_false","answer":"true","points":1}}
\`\`\`

\`\`\`airalogy.quiz/question id="quiz_single"
{"label":"Q2 [单选题] 高纯度双链 DNA 样本的标准 A260/A280 合格区间是？","required":false,"params":{"kind":"single","options":"1.10 - 1.45|1.80 - 2.00|2.35 - 2.60","answer":"1.80 - 2.00","points":2}}
\`\`\`

\`\`\`airalogy.quiz/question id="quiz_multiple"
{"label":"Q3 [多选题] 配制高保真 PCR 反应体系时，下列哪些属于必需的防污染与质控操作？","required":false,"params":{"kind":"multiple","options":"在 4°C 冰盒或冷块上配制反应预混液|设立无模板阴性对照管 (NTC)|使用无核酸酶水与带滤芯枪头|将 Master Mix 在 65°C 水浴敞口预热 30 分钟","answer":"在 4°C 冰盒或冷块上配制反应预混液|设立无模板阴性对照管 (NTC)|使用无核酸酶水与带滤芯枪头","points":3}}
\`\`\`

\`\`\`airalogy.quiz/question id="quiz_blank"
{"label":"Q4 [填空题] 用于监测反应试剂是否存在外源核酸污染的“无模板阴性对照”标准英文缩写是？","required":false,"params":{"kind":"blank","answer":"NTC|No Template Control","points":2}}
\`\`\`

\`\`\`airalogy.quiz/question id="quiz_open"
{"label":"Q5 [简答题 · 关键词 Rubric 评分] 当实测 DNA 浓度低于阈值或 A260/A280 偏离合格区间时，进入下游扩增前应采取哪些处理步骤？（提示：包含“纯化”或“乙醇沉淀”或“稀释”等要点）","required":false,"params":{"kind":"open","answer":"乙醇沉淀|纯化|稀释","points":3}}
\`\`\`

\`\`\`airalogy.quiz/question id="quiz_scale"
{"label":"Q6 [量表题] 请评估您对本综合实验方案及数字化质控流程的操作熟练度：","required":false,"params":{"kind":"scale","options":"需全程带教|掌握基础步骤|可独立规范执行|熟练排障与复核|可指导团队成员","points":4}}
\`\`\`

- [ ] 已完整核对受试者人口学信息、前序记录引用、质粒图谱及准入考核结果 {#check:all_plugins_verified required}
`,
      "protocol.toml": `[protocol]
id = "lab.all-plugin-showcase"
version = "1.0.0"
aimd_version = "2.0"
kind = "airalogy.core/experiment"
title = "全插件综合科研测试方案 (All-Plugin Showcase)"
description = "一站式覆盖中文人口学 5 字段、文件/实体/记录引用、Bio 质粒环形图、Python 代码、校准 pH、计时器及 Quiz 6 大题型自动评分。"

[requires]
capabilities = ["artifacts:read", "artifacts:write"]

[fields.sample_code]
label = "样本编号 (Sample Code)"
default = "COHORT-2026-A01"

[fields.specimen_matrix]
type = "enum"
label = "样本基质 (Matrix)"
default = "Whole Blood"

[fields.specimen_matrix.params]
values = ["Whole Blood", "PBMC", "Saliva", "FFPE Tissue"]

[fields.dna_conc_ng_ul]
type = "decimal"
label = "DNA Concentration"

[fields.dna_conc_ng_ul.params]
min = 0
unit = "ng/uL"

[fields.purity_260_280]
type = "decimal"
label = "A260/A280"

[fields.purity_260_280.params]
min = 0
max = 4

[fields.qc_verdict]
type = "bool"
label = "QC Pass"

[fields.qc_verdict.params]
role = "verdict"

[fields.cohort_entity]
type = "entity_ref?"
label = "关联方案或样本库实体 (Entity Reference)"

[fields.upstream_record]
type = "record_ref?"
label = "前序抽提质控记录引用 (Record Reference)"

[fields.qc_gel_attachment]
type = "file?"
label = "电泳图谱或知情同意附件 (Verified File Reference)"

[fields.qc_python_script.default]
type_uri = "airalogy.code/source-code"
language = "python"
filename = "verify_amplicon.py"
source = '''def verify_qc(conc_ng_ul: float, a260_a280: float, seq: str) -> dict:
    gc = (seq.count("G") + seq.count("C")) / max(len(seq), 1)
    passed = conc_ng_ul >= 20.0 and 1.80 <= a260_a280 <= 2.00
    return {"passed": passed, "length_bp": len(seq), "gc_ratio": round(gc, 3)}
'''

[[assigners]]
id = "evaluate_showcase_qc"
scope = "record"
trigger_mode = "auto_readonly"
outputs = ["qc_verdict"]
runtime = "expr-v1"
expr = "dna_conc_ng_ul >= 20 and (purity_260_280 >= 1.8 and purity_260_280 <= 2.0)"
`,
    },
  },
  {
    key: "mendel_cross_v2",
    label: "豌豆单因子杂交与 F2 分离统计 (v2.0 多阶段时间轴模板)",
    description:
      "Airalogy Spec v2.0 longitudinal protocol template: 4 scheduled stages projected onto the Lab Calendar (+7d unbagging, +85d F1 harvest, +240d F2 scoring), non-blocking Benchtop Countdown Utility, semantic roles, hydrated lot/record references, and live 3:1 verdict.",
    files: {
      "protocol.aimd": `# 豌豆人工杂交与 F2 分离统计（单因子杂交 v2.0）

以两个纯系亲本进行单因子人工去雄、授粉与套袋隔离，按时间轴分阶段封存数据并在 **Calendar** 自动生成后续复查与收获日程。

## 阶段一：杂交设计与人工授粉 {#stage:pollination}

登记杂交组合编号 {{cross_code}}，选择研究性状对 {{trait_pair}} 与杂交方向 {{cross_direction}}，并关联纯系亲本种子批与验证记录：

- 母本种子批：{{maternal_lot}}
- 父本种子批：{{paternal_lot}}
- 母本纯系验证记录：{{maternal_verification}}
- 父本纯系验证记录：{{paternal_verification}}
- 授粉日期时间：{{pollination_at}}

> 人工去雄与授粉现场可选用右侧桌面计时工具控制花粉活性窗口（纯工具，不写入实验数据）：

\`\`\`utility airalogy.timer/countdown id="pollen_window_timer" title="花粉活性操作计时器"
default_target_seconds = 900
\`\`\`

- [ ] 已于花蕾未开裂前完成去雄并套袋隔离 {#check:emasculation_and_bagged required}

## 阶段二：拆袋与坐果确认 {#stage:unbagging after="pollination" offset="7d" window="1d"}

授粉满 7 天后拆袋检查子房膨大情况，记录坐果荚数 {{pod_set_count}} 与隔离袋完整状态 {{bag_intact}}。

- [ ] 隔离袋完好无外来花粉污染 {#check:isolation_intact required}

## 阶段三：F1 收获与显性一致性 {#stage:f1_harvest after="pollination" offset="85d" window="7d"}

成熟后单株收获 F1 种子，记录收获 F1 种子总数 {{f1_seed_count}} 与 F1 显性表型 {{f1_dominant_trait}}。

- [ ] F1 全部个体均表现为同一显性性状 {#check:f1_uniform required}

## 阶段四：F2 分离比统计与判定 {#stage:f2_scoring after="f1_harvest" offset="240d" window="14d"}

次年种植 F1 种子并逐株统计 F2 群体表现型：

- F2 种植年份：{{f2_planting_year}}
- F2 显性株数：{{f2_dominant_count}}
- F2 隐性株数：{{f2_recessive_count}}
- F2 总株数（自动计算）：{{f2_total_count}}
- 显性比例（自动计算）：{{f2_dominant_ratio}}
- 3:1 分离比判定（自动计算）：{{segregation_pass}}
`,
      "protocol.toml": `[protocol]
id = "mendel.pea-monohybrid-cross"
version = "2.0.0"
aimd_version = "2.0"
ir_version = "2.0"
kind = "airalogy.core/experiment"
title = "豌豆人工杂交与 F2 分离统计（单因子杂交）"
description = "基于 Airalogy v2.0 时间轴的跨年度孟德尔单因子杂交协议：4 个可独立封存阶段自动投影至实验室日历。"

[fields.cross_code]
title = "杂交组合编号"
role = "context"

[fields.trait_pair]
type = "enum"
title = "研究性状对"
role = "context"

[fields.trait_pair.params]
values = ["种子形状（圆/皱）", "子叶颜色（黄/绿）", "花色（紫/白）", "株高（高/矮）"]

[fields.cross_direction]
type = "enum"
title = "杂交方向"
role = "context"

[fields.cross_direction.params]
values = ["正交（♀ × ♂）", "反交（♂ × ♀）"]

[fields.maternal_lot]
type = "entity_ref"
title = "母本种子批"
role = "lineage"

[fields.maternal_lot.params]
entity_type = "inventory.lot"

[fields.paternal_lot]
type = "entity_ref"
title = "父本种子批"
role = "lineage"

[fields.paternal_lot.params]
entity_type = "inventory.lot"

[fields.maternal_verification]
type = "record_ref?"
title = "母本纯系验证记录"
role = "lineage"

[fields.paternal_verification]
type = "record_ref?"
title = "父本纯系验证记录"
role = "lineage"

[fields.pollination_at]
type = "datetime"
title = "去雄与授粉时间"
role = "input"

[fields.pod_set_count]
type = "int"
title = "坐果荚数"
role = "observation"

[fields.pod_set_count.params]
min = 0

[fields.bag_intact]
type = "bool"
title = "隔离袋完好"
role = "observation"

[fields.f1_seed_count]
type = "int"
title = "收获 F1 种子数"
role = "observation"

[fields.f1_seed_count.params]
min = 1

[fields.f1_dominant_trait]
title = "F1 显性表型"
role = "observation"

[fields.f2_planting_year]
type = "int"
title = "F2 种植年份"
role = "context"

[fields.f2_planting_year.params]
min = 1850
max = 2100

[fields.f2_dominant_count]
type = "int"
title = "F2 显性株数"
role = "observation"

[fields.f2_dominant_count.params]
min = 0

[fields.f2_recessive_count]
type = "int"
title = "F2 隐性株数"
role = "observation"

[fields.f2_recessive_count.params]
min = 0

[fields.f2_total_count]
type = "int"
title = "F2 总株数"
role = "verdict"

[fields.f2_dominant_ratio]
type = "decimal"
title = "显性比例"
role = "verdict"

[fields.segregation_pass]
type = "bool"
title = "3:1 分离比判定"
role = "verdict"

[fields.segregation_pass.params]
role = "verdict"

[[assigners]]
id = "calc_f2_segregation"
scope = "record"
trigger_mode = "auto_readonly"
inputs = ["f2_dominant_count", "f2_recessive_count"]
outputs = ["f2_total_count", "f2_dominant_ratio", "segregation_pass"]
runtime = "expr-v1"

[assigners.outputs_expr]
f2_total_count = "f2_dominant_count + f2_recessive_count"
f2_dominant_ratio = "round(f2_dominant_count / max(f2_dominant_count + f2_recessive_count, 1), 3)"
segregation_pass = "(f2_dominant_count + f2_recessive_count) >= 25 and (f2_dominant_count / max(f2_dominant_count + f2_recessive_count, 1)) >= 0.72 and (f2_dominant_count / max(f2_dominant_count + f2_recessive_count, 1)) <= 0.78"
`,
    },
  },
];
