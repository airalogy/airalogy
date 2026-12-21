// The brief is fixed before staging. Neither the book nor its timestamps impersonate the paper's authors.
import assert from "node:assert/strict";
import { people } from "../pea-letters/story.js";

export const premise =
  "杜若只有一次给三地种子分装贴签的机会。两张表把同一对编号写反了。她得让一个从没进过库房的人独自查回每个结论，否则全组六年的观察都可能落在错误的材料上。";
assert(premise.includes("机会") && premise.includes("否则"));

const role = (name: string, title: string, address: string) => ({
  name,
  title,
  email: address + "@pea160.example",
});
export const crew = {
  ...people,
  norwich: role("Anna Reed", "诺里奇种质保管员", "anna.reed"),
  field: role("许禾", "田间表型负责人", "xu.he"),
  bench: role("周予安", "测序与样本管理员", "zhou.yuan"),
  compute: role("唐朔", "计算生物学工程师", "tang.shuo"),
  audit: role("陆宁", "独立数据复核员", "lu.ning"),
  ops: role("何嘉敏", "实验室运营主管", "he.jiamin"),
};
export type Scientist = Exclude<keyof typeof crew, "mendel">;
export const wants: Record<keyof typeof crew, string> = {
  archives:
    "让接班人只凭半张标签也能找到种子。怕把两个品系合成一个。起初为了省位置想删掉旧名，后来坚持留下两份互相矛盾的原表。",
  host: "沈老师要按时交稿，也要让被删掉的限定词有地方可查。",
  norwich: "我只肯为自己保管过的旧签作证，别让我替新编号签字。",
  field: "花期不会等返工。我要分清没看到、看不清和确实没有。",
  bench: "剩下的材料得够复查。交接时每一管都要能退回原架。",
  compute: "同事接手时，坐标、输入和版本要能一起带走。",
  stats: "我要知道分母里每一株凭什么被算进去。",
  audit: "给我可以重查的原件，我不替缺失的观察下结论。",
  ops: "经费只能花一次，库位、发料和结余必须平得上。",
  mendel: "只读来信。我先问肉眼数的是什么，再问你们叫它什么。",
};
assert.equal(new Set(Object.values(crew).map((p) => p.email)).size, Object.keys(wants).length);

export const spine = [
  "杜若接手一柜写着旧名字的豌豆。",
  "每天，她把袋上的名字抄到新签上，再按名字发往田间。",
  "直到一对号码在两本表里互换了位置。",
  "于是她把两条关联扣下，请许禾按地点和器官重读原始观察。",
  "原始观察保留了一株看起来普通的 JI1713，迫使林砚回看家系。",
  "家系表里却有重名和空行，陆宁拒绝把全表行数当作受评株数。",
  "为让外人也能重算，唐朔按版本打包了原表，发现相同的表对应两个分母。",
  "最后，团队给两个分母分别签了出处，把原因留在待查栏。",
  "从此，接班人读到一句话，就能查到谁曾经拒绝签字，为什么。",
];
assert(spine.length === 9 && spine.every(Boolean));

export type Scene = {
  id: string;
  act: string;
  title: string;
  place: string;
  dates: [string, string, string];
  team: [Scientist, Scientist, Scientist];
  source: string;
  files: string[];
  trigger: string;
  constraint: string;
  objective: string;
  friction: string;
  before: string;
  question: string;
  decision: string;
  next: string;
  held: boolean;
};
export const checkpoints = [
  "第一位签名及现场记录",
  "不同经手人的质疑与原件",
  "复核人签署范围或留置",
  "重新读回整条交接及三个修订摘要",
];
export const acts = ["I · 一袋种子的去向", "II · 从表型到解释", "III · 把疑点交给读者"];

// Three local timestamps per scene, in project time (Asia/Shanghai).
// Capture, challenge and independent disposition. The antecedent is a separate thread,
// so quarantining a claim never silently releases it in the next scene.
type Brief = Omit<Scene, "before" | "question" | "decision" | "next">;
const plan: Brief[] = [];
function scene(
  act: number,
  title: string,
  place: string,
  days: string,
  team: Brief["team"],
  source: string,
  files: string,
  trigger: string,
  constraint: string,
  objective: string,
  friction: string,
  held = false,
) {
  const i = plan.length;
  const dates = days
    .split(" ")
    .map((day, j) => day + "T" + ["09:12", "14:35", "17:08"][j] + ":00+08:00") as Scene["dates"];
  assert.equal(dates.length, 3);
  assert(new Set(team).size === 3);
  for (const [j, t] of dates.entries())
    assert(Date.parse(t) > Date.parse(j ? dates[j - 1]! : (plan.at(-1)?.dates[2] ?? "2019-01-01")));
  assert(acts[act - 1] && [title, place, source, files, trigger, constraint, objective, friction].every(Boolean));
  plan.push({
    id: String(i + 1).padStart(2, "0"),
    act: acts[act - 1]!,
    title,
    place,
    dates,
    team,
    source,
    files: files.split(" "),
    trigger,
    constraint,
    objective,
    friction,
    held,
  });
}
scene(
  1,
  "抽屉只能放下一行字",
  "深圳",
  "2019-03-11 2019-03-12 2019-03-13",
  ["archives", "norwich", "host"],
  "start:0",
  "s1",
  "第一批标签要付印",
  "材料有别名，小签仅容一行",
  "把半张标签交给另一地也能找回原袋",
  "异地找回旧号",
);
scene(
  1,
  "最后 67 份，算进谁的分母",
  "诺里奇",
  "2019-03-28 2019-04-01 2019-04-02",
  ["norwich", "stats", "archives"],
  "start:1",
  "s1 fig1",
  "有了双签，还得知道该印多少份",
  "核心组和补充材料来源不同",
  "锁定入组清单和统计单位",
  "抽样框混用",
);
scene(
  1,
  "收货台上多了一格",
  "深圳 · 冷库",
  "2019-05-17 2019-05-18 2019-05-20",
  ["ops", "archives", "bench"],
  "start:2",
  "s1",
  "清单要变成实物库位",
  "箱格数和袋数不相等",
  "复点余格并追到交接双方",
  "箱号与材料号脱节",
);
scene(
  1,
  "一页没有年份的旧账",
  "诺里奇",
  "2019-09-09 2019-10-03 2019-11-04",
  ["norwich", "field", "archives"],
  "field:0",
  "traits phenotypes",
  "入库前就有一份表型表",
  "旧档缺单次观察日期",
  "把历史基线从新季分离",
  "导入日误作观察日",
);
scene(
  1,
  "院子里最后一朵花",
  "诺里奇",
  "2020-03-18 2020-06-24 2020-08-20",
  ["field", "norwich", "audit"],
  "field:1",
  "phenotypes traits",
  "旧账不能代替同季观察",
  "花期错开，缺测和阴性混写",
  "留下本季能复核的观察范围",
  "漏测被默认为零",
);
scene(
  1,
  "两张黄色便签",
  "深圳 · 观察棚",
  "2020-11-26 2021-02-18 2021-03-22",
  ["field", "archives", "stats"],
  "field:2",
  "traits phenotypes",
  "第二个站点沿用了旧表头",
  "同一个词指向两种器官",
  "确认每一条颜色记录的观测对象",
  "跨站点复用错误字段",
);
scene(
  1,
  "拆开的样品袋",
  "深圳 · 样本室",
  "2021-04-06 2021-08-13 2021-11-08",
  ["bench", "compute", "archives"],
  "map:0",
  "s1",
  "颜色分开了，序列如何回到那一袋",
  "测序统计多出未配深圳号的行",
  "原样保留额外行，限定护照连接范围",
  "按行序接错样本",
);
scene(
  1,
  "覆膜下的第二季",
  "深圳",
  "2021-12-02 2022-03-09 2022-04-15",
  ["ops", "field", "audit"],
  "field:3",
  "phenotypes traits",
  "再次发料需要沿用材料身份",
  "两季可比较的性状不同",
  "按季冻结观察字典并记录结余",
  "跨季覆盖原数",
);
scene(
  1,
  "一份样本只有 16.83×",
  "深圳 · 计算室",
  "2022-05-18 2022-06-24 2022-07-12",
  ["bench", "compute", "stats"],
  "map:1",
  "s1",
  "第二季合入前要核对测序表",
  "总体约数遮住单样本差异",
  "保留单样本值和总体统计口径",
  "汇总覆盖异常值",
);
scene(
  1,
  "北方站寄来的空格",
  "哈尔滨",
  "2022-08-01 2022-09-12 2022-09-15",
  ["field", "stats", "norwich"],
  "field:4",
  "phenotypes traits",
  "测序均值不能补掉缺失的表型",
  "同年两地的覆盖范围不同",
  "按地块和季节标出缺测",
  "在转表时丢失环境列",
);
scene(
  1,
  "同一行的两年夏天",
  "哈尔滨",
  "2023-04-17 2023-07-19 2023-09-14",
  ["field", "archives", "compute"],
  "field:5",
  "phenotypes traits",
  "北方站需要第二年列才能纵向看",
  "两行表头，年份写在下行",
  "逐列留下原名和来源",
  "空白合并单元格",
);
scene(
  1,
  "这条坐标在哪张图上",
  "深圳 · 计算室",
  "2023-09-21 2023-10-10 2023-10-18",
  ["compute", "stats", "audit"],
  "map:2",
  "s1",
  "环境已经分开，图谱也要对齐",
  "两套参考组装的坐标不可互换",
  "锁定主参考与原始计数",
  "参考版本丢失",
);
scene(
  1,
  "两袋暂不发出",
  "深圳 · 库房",
  "2023-11-06 2023-12-08 2023-12-11",
  ["archives", "field", "audit"],
  "passport:JI3636",
  "s1 s7 accessions",
  "表型与图谱回接时出现错位",
  "两对 JI 与 SZPS 编号交叉",
  "原件并存，暂停两条跨表连接",
  "自动合并异名",
  true,
);
scene(
  2,
  "先看亲缘，再看峰",
  "深圳",
  "2023-12-15 2024-01-08 2024-01-17",
  ["stats", "compute", "audit"],
  "map:3",
  "s1 fig1",
  "暂缓两条连接后仍需解释群体结构",
  "分群标签会被误作物种",
  "限定群体模型含义",
  "混用模型和分类",
);
scene(
  2,
  "四个老问题也要重看",
  "深圳 · 标本室",
  "2024-02-01 2024-02-07 2024-02-10",
  ["field", "stats", "host"],
  "classic:3",
  "s7 fig2 s13",
  "要知道模型是否还能认出旧信号",
  "二分类图压掉原始多级代码",
  "为粒形、子叶、花色和株高分别存原码",
  "把表型直接倒推为等位型",
);
scene(
  2,
  "黄色的荚，完整的编码区",
  "深圳 · 分子组",
  "2024-02-14 2024-02-21 2024-02-27",
  ["bench", "compute", "stats"],
  "pods:1",
  "fig3 s13",
  "荚色得独立解释",
  "邻近缺失与编码区完整同时存在",
  "将结构、转录本和功能解释分层",
  "在图注中丢掉位置关系",
);
scene(
  2,
  "剥开荚壁以后",
  "诺里奇",
  "2024-03-09 2024-03-15 2024-03-20",
  ["norwich", "bench", "audit"],
  "pods:3",
  "s13 ed4",
  "荚色解释不了荚形",
  "组织观察和成熟整荚不等价",
  "保留 P 与 V 各自支持程度",
  "把共现写成证实",
  true,
);
scene(
  2,
  "两株都叫 F1-3 D1",
  "诺里奇 · 家系柜",
  "2024-03-22 2024-03-25 2024-03-27",
  ["archives", "stats", "audit"],
  "family:71",
  "family s13",
  "要回家系查荚形",
  "两个标签各出现两次",
  "按原行保留 405 条，暂停按标签去重",
  "自动去重",
  true,
);
scene(
  2,
  "那一株看起来很普通",
  "深圳 · 样本室",
  "2024-04-02 2024-04-04 2024-04-05",
  ["field", "compute", "archives"],
  "flower:1",
  "ed5 ed6 s7",
  "家系的外观不能直接预测遗传型",
  "两套单倍型编号含义不同",
  "从 JI1713 的原始外观追到候选区间",
  "丢弃不合模型的材料",
);
scene(
  2,
  "32 株，三种计数单位",
  "深圳 · 遗传组",
  "2024-04-11 2024-04-16 2024-04-19",
  ["stats", "field", "audit"],
  "flower:4",
  "ed7 family",
  "单个位点解释不了所有外观",
  "家系表只有表型，不能认出例外株",
  "把双位点假说和未定的 Mfa 身份分开",
  "从表型冒认个体",
  true,
);
scene(
  2,
  "缺一个字母的缩写",
  "深圳 · 计算室",
  "2024-04-25 2024-05-02 2024-05-08",
  ["compute", "stats", "audit"],
  "traits:0",
  "traits hits fig4",
  "要把其他性状也交给读者",
  "性状表与关联表有未逐字匹配的简称",
  "核对性状、关联条数及未连接行",
  "近似匹配擅自改名",
  true,
);
scene(
  3,
  "投稿当天的代码停在哪里",
  "深圳",
  "2024-05-23 2024-05-28 2024-05-31",
  ["compute", "ops", "host"],
  "review:0",
  "old_code commits",
  "表、图、脚本要按版本归档",
  "仓库日期无法证明实际运行版本",
  "把投稿与代码快照分开登记",
  "网页链接漂移",
);
scene(
  3,
  "两个公开入口",
  "深圳 · 资料室",
  "2024-06-03 2024-06-07 2024-06-12",
  ["archives", "stats", "audit"],
  "review:2",
  "br rs rs_tables",
  "投稿后公开文本有两个入口",
  "行号相同但页码和附件不同",
  "保留 395 的两处页码与早期表号",
  "只留最新一版",
);
scene(
  3,
  "第一轮来信",
  "深圳",
  "2024-08-09 2024-08-21 2024-09-02",
  ["host", "stats", "audit"],
  "review:5",
  "review reviewindex",
  "评审要知道筛选依据",
  "阈值说明和候选证据混在一起",
  "逐项挂接问题、答复页和责任人",
  "回复错配审稿人",
);
scene(
  3,
  "两个名字，一个候选",
  "诺里奇",
  "2025-01-14 2025-01-24 2025-01-27",
  ["compute", "norwich", "host"],
  "review:7",
  "review ed4 s13",
  "返修回到荚形的争论",
  "同一基因两种编号，V 的表型证据仍不足",
  "确认 P 别名，保留 V 未决",
  "以命名澄清代替功能验证",
  true,
);
scene(
  3,
  "仓库里最后一次提交",
  "深圳 · 计算室",
  "2025-03-01 2025-03-05 2025-03-06",
  ["bench", "compute", "audit"],
  "review:8",
  "commits code bundle",
  "返修要求代码能被别人找到",
  "同一天有两次提交",
  "固化时间、哈希和使用边界",
  "以最新版本冒充历史环境",
);
scene(
  3,
  "一个运行究竟有几个文件",
  "深圳 · 数据托管",
  "2025-03-12 2025-03-30 2025-04-03",
  ["host", "bench", "ops"],
  "release:4",
  "runs crosswalk metrics",
  "接收后需冻结数据交接范围",
  "转录组运行的文件数不固定",
  "核对三个数据集的逐文件清单及本地边界",
  "按双端假设丢文件",
);
scene(
  3,
  "同一张表，第二个分母",
  "深圳 · 校样桌",
  "2025-04-21 2025-04-22 2025-04-23",
  ["stats", "archives", "audit"],
  "flower:2",
  "changes br rs_tables family paper",
  "定稿与预印本数字不一致",
  "两版表型的 405 行完全一致",
  "绑定两个版本，等待独立受评清单",
  "新版覆盖旧版",
  true,
);

export const briefs: readonly Brief[] = plan;
export const continuity = {
  canon: "每场保存三次独立身份的现场签记和当时的记录修订。公开材料留在原件栏，日程、调配、发言是模拟。",
  threads: plan.filter((s) => s.held).map((s) => s.id),
  decisions: plan.map((s) => ({
    id: s.id,
    previous: Number(s.id) > 1 ? plan[Number(s.id) - 2]!.id : null,
    evidence: s.source,
    action: s.held ? "补充证据" : "限定在本场范围内结项",
  })),
};
assert.equal(plan.length, 28);
assert.equal(continuity.threads.length, 7);
