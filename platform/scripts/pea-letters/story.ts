// Fictional reading seminar. Numbers refer to the cited publications, never to the teaching garden.
export const sources = {
  history: "https://cs.brown.edu/people/rblumber/MendelWeb/Mendel.html",
  paper: "https://doi.org/10.1038/s41586-025-08891-6",
  text: "https://pmc.ncbi.nlm.nih.gov/articles/PMC12221995/",
  agis: "https://agis.caas.cn/tplb/d778d02cc5454c358207e5c2ca1fad93.htm",
  jic: "https://www.jic.ac.uk/press-release/a-legacy-unlocked-mendel-inspired-breakthrough-that-could-transform-global-pea-farming/",
  article: "https://www.kerui.org/NewsDetail.aspx?ID=1252",
};

export const people = {
  host: { name: "沈知遥", title: "遗传学教师", email: "admin@demo.lab" },
  mendel: { name: "Gregor Mendel（格雷戈尔·孟德尔）", title: "历史通信员", email: "mendel@st-thomas.brno" },
  archives: { name: "杜若", title: "种质档案员", email: "du.ruo@pea160.example" },
  stats: { name: "林砚", title: "统计遗传学研究员", email: "lin.yan@pea160.example" },
};
export type Author = keyof typeof people;

export const lab = {
  name: "豌豆基因组实验室",
  slug: "pea-genomics-2025",
  intro:
    "深圳，2025 年。打开 Mail，读《那 32 株，您会记在哪一栏？》。这是一次虚构的跨时空通信，计数取自两篇公开论文。",
};

export const project = {
  slug: "letters_to_mendel",
  name: "给孟德尔的回信（1865–2025）",
  description:
    "397 株豌豆中，有 32 株让研究员停下了笔。先读 Mail 里的来信，在 Records 对照两代人的计数，再到 Protocols 写下你的回信。人物通信为教学虚构。",
  metadata: {
    start_date: "2025-04-23",
    target_end_date: "2025-04-28",
    location: "深圳 · 布尔诺（虚构通信）",
    tags: ["豌豆", "遗传学史", "论文精读"],
    workspace_profile: "academic_minimal",
    pinned_menu_ids: [
      "project_correspondence",
      "project_knowledge",
      "project_analysis",
      "project_meetings",
      "project_files",
      "project_workflows",
    ],
  },
};

// Mendel, Experiments in Plant Hybridization, first generation from the hybrids, experiments 1–7.
const counts = [
  ["01 种子形状", "粒", "圆粒", 5474, "皱粒", 1850],
  ["02 子叶颜色", "粒", "黄色", 6022, "绿色", 2001],
  ["03 种皮与花色", "株", "有色种皮、紫红花", 705, "白色种皮、白花", 224],
  ["04 成熟荚形", "株", "饱满", 882, "缢缩", 299],
  ["05 未熟荚色", "株", "绿色", 428, "黄色", 152],
  ["06 花的位置", "株", "腋生", 651, "顶生", 207],
  ["07 茎长", "株", "高茎", 787, "矮茎", 277],
] as const;
export const oldRows = counts.map(([title, unit, first, first_count, second, second_count]) => ({
  title,
  unit,
  first,
  first_count,
  second,
  second_count,
  source: sources.history,
}));

// Separate levels of evidence. These are reading notes, not reconstructed individual plant data.
const evidence = [
  [
    "01 从种质库到三地观察",
    "多样性群体与方法部分",
    "697 份种质",
    "2019 年引入深圳。论文汇集了诺里奇、深圳、哈尔滨等地 2020–2023 年的表型资料。",
    "697 是种质份数。32 株例外出自另一项家系分析。",
  ],
  [
    "02 未熟荚色",
    "Gp / gp",
    "约 100 kb 缺失",
    "ChlG 上游的结构变化与跨基因融合转录本及叶绿素合成异常有关。",
    "只看 ChlG 编码区可能遗漏关键变化。",
  ],
  [
    "03 成熟荚形",
    "P 与 V",
    "两条遗传路径",
    "p 涉及 PsCLE41 提前终止。V 的强候选为 PsMYB26，其上游有约 23 kb 的 Ogre 插入。",
    "相似的荚壁表型可有不同来由。无法仅凭旧文判定孟德尔用过哪一种。",
  ],
  [
    "04 花序与茎带化",
    "Fa 区域与 JI1713",
    "5 bp 缺失",
    "PsCIK2/3 的缺失与带化相关。JI1713 携带该缺失，通常却不显带化。",
    "JI1713 是种质编号，不能把它当作下一个家系中的某一株。",
  ],
  [
    "05 那 32 株",
    "JI2822 × JI0816 的 F₂",
    "32 / 397 株",
    "论文记载，397 株受评个体中有 32 株携带隐性变异，外观却被评为野生型。",
    "32 是一种不一致组合的株数。397 是整个受评群体，不是特定基因型的总数。",
  ],
  [
    "06 留在铅笔稿上的解释",
    "扩展数据图 7 与 F₃",
    "Fa 与 Mfa 模型",
    "第 6 号染色体上的修饰位点可能使带化延迟或减弱。后代的标记与观察支持双位点模型。",
    "论文尚未确定 Mfa 的分子身份。用花的位置判为正常时，茎部仍可能呈现部分带化。",
  ],
] as const;
export const newRows = evidence.map(([title, scope, finding, observation, limit]) => ({
  title,
  scope,
  finding,
  observation,
  limit,
  source: sources.text,
}));

export const letters: {
  subject: string;
  refs: "archive" | "pods" | "flowers";
  messages: [string, Author, Author, string][];
}[] = [
  {
    subject: "那 32 株，您会记在哪一栏？",
    refs: "flowers",
    messages: [
      [
        "2025-04-26T08:10:00+08:00",
        "stats",
        "mendel",
        "孟德尔先生，\n\n昨夜我把您第六项试验的数字抄在纸上。腋生 651 株，顶生 207 株。纸背是刚读到的另一组数。\n\n在一批 397 株豌豆里，32 株按花的位置看很寻常，体内却带有与茎顶摊宽有关的隐性变化。我已经在表上画了两栏。您会把它们记在哪一栏？\n\n林砚　深圳",
      ],
      [
        "2025-04-26T09:02:00+08:00",
        "mendel",
        "stats",
        "林先生，\n\n承蒙寄来两张表。我把第二张翻了两次，仍未找到那两栏的题目。\n\n倘若问花着生在何处，我便照看见的地方记下。倘若问这一株将把什么传给后代，我则须向您讨下一页。\n\n还有一事。您写的三百九十七株，是园中凡经查验的，还是只有您所说带着那种变化的？此处若含糊，我不敢算。\n\n格雷戈尔·孟德尔　布尔诺，一八六六年",
      ],
      [
        "2025-04-27T09:22:00+08:00",
        "stats",
        "mendel",
        "先生，\n\n397 是受评的全部植株。您这一问，替我划掉了报告里的「外显率」三个字。32 除以 397，约为 8.06%，只说明这批植株中有多少属于这一种例外。\n\n您要的下一页找到了。论文的扩展数据图 7 和下一代的记录，支持另一处遗传差异在起作用。它有个暂用的名字 Mfa。至于它究竟是什么，我先把这格留白。\n\n林砚",
      ],
      [
        "2025-04-28T07:15:00+08:00",
        "mendel",
        "host",
        "沈女士，\n\n得信，甚慰。烦您把林先生的纸背也印给学生。若将两张表裁开，恐怕有人会以为我当年在布尔诺也数过那三百九十七株。\n\n我还欠学生一个问题。倘若花生在枝侧，而茎的顶端有些扁阔，谁肯替这株豌豆写一句不曾多说、也不曾少说的话？\n\n格雷戈尔·孟德尔",
      ],
    ],
  },
  {
    subject: "同样缢缩的豆荚，标签能写成一样吗？",
    refs: "pods",
    messages: [
      [
        "2025-04-25T08:30:00+08:00",
        "archives",
        "host",
        "知遥，\n\n我给第四项试验做了两张卡。第一张画豆荚，下面抄了 882 和 299。第二张写 P 和 V。把卡放在一起才发现，第二张背后那个问题，我答不出来。孟德尔手里的究竟是哪一种？\n\n杜若",
      ],
      [
        "2025-04-25T11:00:00+08:00",
        "host",
        "archives",
        "杜若，\n\n把那个问号也印上。论文说两条路径都可能影响荚壁，旧文留给我们的是荚形。请把第五项的绿荚和黄荚另放一页，免得同学又把未熟荚色和成熟种子里的颜色混在一起。\n\n沈知遥",
      ],
    ],
  },
  {
    subject: "从 C-06 寄来的三个问号",
    refs: "archive",
    messages: [
      [
        "2025-04-23T23:18:00+08:00",
        "archives",
        "mendel",
        "孟德尔先生，\n\n深圳已过晚上十一点。我在您那座花园的旧档案里翻到 C-06 的便条。V14 那一畦里，有三株比旁边的高，开紫花，花挤在茎顶。\n\n今晚刚读到一篇研究，也有花挤作一团的豌豆。我差点就把那三株的标签改了。\n\n杜若",
      ],
      [
        "2025-04-24T07:10:00+08:00",
        "mendel",
        "archives",
        "杜女士，\n\n多谢您尚未改动小签。那年我先去翻同一位种商送来的另一包种子，颇费了些时候。请把园中所见与您从新文章里读来的各留一行。\n\n两行字挨得近，未必就是同一株豌豆。\n\n格雷戈尔·孟德尔",
      ],
    ],
  },
];

export const guides = [
  {
    id: "pea.historical-counts",
    title: "01 · 重读孟德尔的七行计数",
    rows: oldRows,
    fields: {
      title: "试验",
      unit: "计数单位",
      first: "第一类",
      first_count: "第一类数量",
      second: "第二类",
      second_count: "第二类数量",
      total: "合计",
      source: "原文",
    },
    text: `打开 Records 里的第六项试验。先遮住两列数字，读一遍列名。孟德尔能直接看见什么？

## 核对一行原文

试验 {{title}}　单位 {{unit}}

| 观察到的形态 | 数量 |
| --- | --- |
| {{first}} | {{first_count}} |
| {{second}} | {{second_count}} |

合计 {{total}}

## 保留原来的单位

头两行数种子，后五行数植株。不要把七行相加当作植株总数。第六行只讨论花的位置。

原文 {{source}}`,
  },
  {
    id: "pea.evidence-review",
    title: "02 · 重读 2025 年论文中的例外",
    rows: newRows,
    fields: {
      title: "证据卡",
      scope: "材料或图表",
      finding: "关键读数",
      observation: "论文报告",
      limit: "结论边界",
      source: "公开全文",
    },
    text: `先读记录 05，再回到记录 04。一个种质编号和一组家系计数能否互相替代？

## 找到证据

{{title}}

材料或图表 {{scope}}

关键读数 {{finding}}

## 分开写观察和解释

论文报告 {{observation}}

凭这份材料能说到哪一步 {{limit}}

公开全文 {{source}}`,
  },
  {
    id: "pea.letter",
    title: "03 · 给布尔诺写一封信",
    rows: [
      {
        title: "示范回信 · 留下两行字",
        observation: "第六项试验里，858 株中有 207 株花序顶生。现代论文中 397 株的分母另有所指。",
        inference: "花序位置与茎顶形态值得分栏保存。修饰位点模型可以解释部分差异。",
        question: "若一株花生在侧面而顶端略宽，您当年会在页边画下什么记号？",
      },
    ],
    fields: {
      title: "信题",
      observation: "一项可以查证的观察",
      inference: "有条件的解释",
      question: "还想问的问题",
    },
    text: `读完 Mail 里孟德尔的最后一个问题，另写一封信。这里保存的是本地课堂作业，不会发送邮件。

## 致孟德尔先生

信题 {{title}}

我在原表中读到 {{observation}}

我的解释是 {{inference}}

我还想请教 {{question}}

**交稿前**　读者能从文字中分清哪句话出自论文，哪句话是你的推断吗？`,
  },
];

export const reports = [
  {
    title: "孟德尔数的是花的位置",
    date: "2025-04-24",
    markdown: `## 第六行的两个数

腋生 651 株，顶生 207 株，合计 858 株。651 ÷ 207 约为 3.14。这个比值比较两种可见的花序位置。

| 试验 | 第一类 | 第二类 | 合计 |
| --- | --- | --- | --- |
${counts.map(([name, unit, a, x, b, y]) => "| " + name + " | " + a + " " + x + " | " + b + " " + y + " | " + (x + y) + " " + unit + " |").join("\n")}

## 为什么要保留列名

第二行的黄色在种子内部，第五行的黄色在尚未成熟的豆荚上。把两个字段都缩成「黄」会丢掉器官和时期。同样，花序顶生与茎带化也要分开描述。

[孟德尔论文英译本 · 第 1 至 7 项试验](${sources.history})。表中数据为公开计数的中文整理。`,
  },
  {
    title: "32 / 397 能回答什么？",
    date: "2025-04-27",
    markdown: `## 先写分母

在 JI2822 × JI0816 的 F₂ 群体中，研究者评定了 397 株。其中 32 株带有隐性变异，外观却被判为野生型。32 ÷ 397 ≈ **8.06%**。这是该组合占全部受评个体的比例。

若要讨论特定基因型的外显率，须先限定这一基因型的全部个体，再数其中表现指定性状的个体。孟德尔的 858 株来自另一项试验，也不能充当这里的分母。

## 翻到下一页

作者提出 Fa 与 Mfa 的双位点模型。第 6 号染色体上的修饰位点可能推迟或削弱带化表现。F₃ 的资料支持这一解释，部分植株仍有程度不同的带化特征。Mfa 的分子身份在文中尚未确定。

**复核问题**　若只记录花长在哪里，茎顶轻微变宽的信息会留在哪一栏？

[Feng 等，Nature（2025）· Fasciation 与扩展数据图 7](${sources.text}#Fig11)。本报告复核公开汇总数字，未重建逐株原始数据。`,
  },
];

export const notes = {
  opening: `## 一封回信，隔了 160 年

1865 年，孟德尔在布尔诺报告豌豆杂交研究，次年论文刊出。2025 年 4 月 23 日，一篇新的豌豆研究在线发表。课堂把两个时刻放在一张桌上。

**从 Mail 开始**　打开《那 32 株，您会记在哪一栏？》。先读林砚的来信，想好自己的答案，再看孟德尔向他讨要哪一页。

**去 Records 找两张表**　旧表找第 06 行，现代证据卡找第 05 行。分别告诉同桌，858 和 397 各自在数什么。Analysis 里有两篇附带数据快照的复核报告。

**回到旧花园**　切换至 Mendel Genetics Lab，在 Knowledge 搜 V14，或在 Mail 搜 C-06。读完那三株豌豆的故事，再回到这里读杜若的信。不要给旧花园的植株补填现代基因型。

**轮到你写**　Protocols 第 03 份表只保存课堂回信。Workflows 可查看一次完整的证据复核。

## 出场人物

沈知遥主持读书课，杜若负责核对档案，林砚负责统计。三人均为虚构人物。共同成员孟德尔沿用旧实验室的账号。回信按孟德尔公开著述的视角创作，均为虚构对白，不能当作史料引用。真实研究者署名见《论文与数据出处》。`,

  archive: `## 1854 年的三株

在 Mendel Genetics Lab 的教学模拟里，花床 C-06 的 V14 有三株异型。旧笔记把同一供应商的 V08 列入对照，在 Q-01 留下待查的问题。读那页时，请分清当场看见的形态与后来提出的解释。

## 2025 年的三十二株

现代论文的 32 株属于 JI2822 × JI0816 家系。它们得到野生型的外观判定，却带有隐性变异。

两页的巧合在于研究者都停下了笔。旧档案追问材料身份，现代研究追问基因型与可见性状的关系。V14、V08 和花床号属于教学情节，没有证据把它们认作论文中的种质。请保留两套编号。

[核对现代研究](${sources.text}#Fig11)`,

  pods: `## 把七行计数翻到背面

沿用旧表的次序，在背面补写今天的遗传学符号。第 1、2、3、7 行的四个基因在这项研究之前已经明确。其余三行是 2025 年论文的重点。

| 旧表中的形态 | 现代文献的索引 |
| --- | --- |
| 01 圆粒与皱粒 | R · 种子淀粉 |
| 02 黄色与绿色子叶 | I · 叶绿素降解 |
| 03 有色与白色种皮、花 | A · 花青素形成 |
| 04 饱满与缢缩的成熟荚 | P 或 V · 荚壁内层 |
| 05 绿色与黄色未熟荚 | Gp · 叶绿素合成 |
| 06 腋生与顶生 | Fa · 注意带化程度和修饰效应 |
| 07 高茎与矮茎 | Le · 赤霉素代谢 |

第三行也有意外。作者报告了罕见的基因内抑制突变，能让一种通常对应白花的 a 等位基因恢复功能。参看补充图 9。花朵重新有了颜色，背后的变异历史仍需保留。

## 黄在哪里？

孟德尔的第五项试验数的是未熟豆荚。428 株绿色，152 株黄色。2025 年研究把黄荚与 ChlG 上游约 100 kb 的缺失联系起来，并观察到跨基因融合转录本。第二项试验数的却是子叶颜色，不能共用这一解释。

## 荚形能认出当年的材料吗？

第四项中 882 株豆荚饱满，299 株缢缩。现代研究发现荚壁缺少硬质内层可与 P 或 V 有关。p 涉及 PsCLE41 提前终止，V 的强候选 PsMYB26 上游可见约 23 kb 的插入。仅凭历史描述无法确定孟德尔当时研究了哪一种，或是否两种都有。

## 当心标题替你下结论

关于花的位置，论文还留下 Mfa 的分子身份这一问题。把「七对性状有了新的分子解释」写成「每一株历史材料都已确定」，就越过了证据。

[论文全文 · Pod colour、Pod shape 和 Fasciation](${sources.text})`,

  sources: `## 原文与二次报道

- [孟德尔，《植物杂交试验》英译本](${sources.history})。1865 年报告，1866 年刊出。七行计数取自第 1 至 7 项试验。
- [Feng 等，Genomic and genetic insights into Mendel’s pea genes](${sources.paper})，Nature 642，980–989，2025 年 4 月 23 日在线发表。[开放全文与扩展数据图 7](${sources.text}#Fig11)。
- [中国农科院深圳农业基因组研究所](${sources.agis}) 和 [John Innes Centre](${sources.jic}) 的团队介绍。论文共同通讯作者为程时锋、Noel Ellis 和 Noam Chayut。课堂人物不代表这些机构或作者。
- [科睿研究院 2025 年 10 月的文章](${sources.article}) 是这堂课的灵感来源。四月的通信是后来创作的故事。

## 三个不能互换的数

697 份种质来自 John Innes 的豌豆种质收藏。2019 年引入深圳，多地表型资料覆盖 2020 至 2023 年。论文还分析了 72 个额外农艺性状。397 株指一批特定 F₂ 家系的受评个体。

数据检索号 PRJCA023166。可从 [SeedStor](https://www.seedstor.ac.uk/) 和 [作者公开代码](https://github.com/ShifengCHENG-Laboratory/MendelPeaG2P) 继续查证。Files 里的 CSV 是课堂整理的汇总表，未导入原始测序文件。`,
};
