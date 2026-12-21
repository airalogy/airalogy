<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { travel, worldUrl } from "../world.js";
import { viewToHash } from "../composables/useShellNavigation.js";
import { History } from "@lucide/vue";
import { invokeCommand } from "../api.js";
import { useLanguage } from "../composables/useLanguage.js";
import SegmentedTabs from "../components/motion/SegmentedTabs.vue";

type Revision = {
  record_id: string;
  revision: number;
  previous_revision: number | null;
  change: string;
  title: string;
  at: string;
  protocol_id: string;
  protocol_version: string;
  lifecycle_state: string;
};
type Detail = { revision: number; digest: string; data: Record<string, unknown> };
type Frame = {
  kind: string;
  action: string;
  entity_id: string;
  occurred_at: string;
  document: {
    name?: string;
    display_name?: string;
    member_name?: string;
    role?: string;
    disabled_at?: string;
    stewardship?: string;
    description?: string;
    visibility?: string;
    metadata_json?: string;
    location?: string;
    team?: string[];
  };
};
type Event = {
  id: string;
  at: string;
  name: string;
  state: string;
  detail: string;
  previous?: string | null;
  state_zh?: string;
  previous_zh?: string;
  changed?: boolean;
};
type Stream = {
  id?: string;
  title: string;
  title_zh?: string;
  items: Event[];
  changes: Event[];
  available: boolean;
  undated: number;
};
type Snapshot = {
  modules: string[];
  lab_projects: { entity_id: string; name: string; action: string; occurred_at: string }[];
  until: string;
  items: Revision[];
  matched: number;
  details: Detail[];
  admin: boolean;
  frames: Frame[];
  streams: Stream[];
  summary: {
    total: number;
    previous: number;
    added: number;
    updated: number;
    edits: number;
    earliest: string | null;
    latest: string | null;
    states: Record<string, number>;
  };
};
const props = defineProps<{
  projectId: string;
  initialTime?: string;
  orgId?: string;
  menus?: { id: string; label: string; label_zh?: string }[];
}>();
const lang = useLanguage();
const t = (en: string, zh: string) => (lang.value.preferences.ui === "zh-CN" ? zh : en);
const time = (s: string) => s.replace("T", " ").slice(0, 19);
const show = (v: unknown) => (v === undefined ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));
const stamp = () => new Date().toISOString().slice(0, 19);
const clock = ref("effective"),
  view = ref("records"),
  mode = ref("instant");
const from = ref(""),
  until = ref(stamp()),
  now = ref(true),
  error = ref(""),
  busy = ref(false),
  search = ref(""),
  changes = ref(false),
  page = ref(0);
function enterWorld() {
  const end = now.value ? new Date() : new Date(until.value + "Z");
  if (!Number.isFinite(end.getTime()) || end.getTime() > Date.now()) {
    error.value = t("Choose a time in the past.", "请选择过去的时间。");
    return;
  }
  travel(
    { until: end.toISOString(), clock: clock.value === "recorded" ? "recorded" : "effective" },
    props.orgId,
    props.projectId,
    "overview",
  );
}
const snapshot = ref<Snapshot>(),
  streams = ref<Stream[]>([]),
  details = ref<Detail[]>([]),
  selected = ref(""),
  reading = ref(false);
const active = ref<{ clock: string; until: string; from?: string }>(),
  years = ref<number[]>([]);
const period = computed(() => !!active.value?.from);
const moduleIds = ref<string[]>([]);
const modules = computed(() => {
  const when = active.value;
  if (!when) return [];
  const clock = when.clock === "recorded" ? "recorded" : "effective";
  const pages = new Set(moduleIds.value);
  return (props.menus ?? [])
    .filter((menu) => pages.has(menu.id))
    .map((menu) => ({
      id: menu.id,
      label: menu.label_zh && lang.value.preferences.ui === "zh-CN" ? menu.label_zh : lang.value.t(menu.label),
      href: worldUrl(
        window.location.href,
        { until: when.until, clock },
        props.orgId,
        props.projectId,
        viewToHash(menu.id).slice(1),
        "workspace",
      ),
    }));
});
const clocks = computed(() => [
  { id: "effective", label: t("Research time", "研究发生时间") },
  { id: "recorded", label: t("Platform time", "平台入库时间") },
]);
const modes = computed(() => [
  { id: "instant", label: t("As of", "时间点") },
  { id: "period", label: t("Compare", "时间段") },
]);
const tabs = computed(() => [
  { id: "records", label: t("Records", "实验记录"), badge: snapshot.value?.summary.total },
  { id: "project", label: t("Lab & project", "组织与项目") },
  { id: "modules", label: t("Project modules", "项目模块"), badge: modules.value.length },
]);
const names = computed<Record<string, string>>(() => ({
  added: t("New", "新增"),
  updated: t("Revised", "修订"),
  unchanged: t("Unchanged", "未变"),
  committed: t("Committed", "已提交"),
  draft: t("Draft", "草稿"),
  in_progress: t("In progress", "进行中"),
  voided: t("Voided", "已作废"),
  lab: t("Lab", "实验室"),
  member: t("Lab member", "实验室成员"),
  principal: t("Project member", "项目成员"),
  project: t("Project", "项目"),
  baseline: t("First observation", "首次留存"),
  insert: t("Added", "新增"),
  update: t("Edited", "修改"),
  delete: t("Removed", "移除"),
  simulation: t("Simulation", "模拟"),
  active: t("Active", "正常"),
  admin: t("Admin", "管理员"),
  viewer: t("Viewer", "只读成员"),
  researcher: t("Researcher", "研究员"),
  participant: t("Participant", "参与者"),
  steward: t("Project steward", "项目负责人"),
  restricted: t("Restricted", "受限项目"),
}));
const name = (s: string) => names.value[s] ?? s.replaceAll("_", " ");
const frames = computed(() => snapshot.value?.frames ?? []);
const latest = computed(() => {
  const state = new Map<string, Frame>();
  for (const f of frames.value) {
    const key = f.kind + f.entity_id;
    if (f.action === "delete" || f.document.disabled_at) state.delete(key);
    else state.set(key, f);
  }
  return [...state.values()];
});
const lab = computed(() => latest.value.find((f) => f.kind === "lab"));
const project = computed(() => latest.value.find((f) => f.kind === "project"));
const others = computed(() =>
  [...new Map(snapshot.value?.lab_projects.map((f) => [f.entity_id, f])).values()].filter(
    (f) => f.action !== "delete",
  ),
);
const milestone = computed(() => latest.value.find((f) => f.action === "simulation"));
const roster = computed(() => latest.value.filter((f) => ["principal", "member"].includes(f.kind)));
// Join identities only within this snapshot. An account's current profile may
// have changed, or the person may have left the lab since this date.
const people = computed(() => {
  const peopleById = new Map<string, { id: string; label: string; role?: string; duty?: string }>();
  for (const f of roster.value) {
    const person = peopleById.get(f.entity_id) ?? { id: f.entity_id, label: "" };
    person.label = f.document.member_name || person.label || f.document.display_name || "";
    if (f.kind === "member") person.role = f.document.role;
    else person.duty = f.document.stewardship;
    peopleById.set(f.entity_id, person);
  }
  return peopleById;
});
const edits = computed(() =>
  frames.value
    .filter((f) => !active.value?.from || Date.parse(f.occurred_at) >= Date.parse(active.value.from))
    .reverse(),
);
function describe(f: Frame) {
  const d = f.document;
  let metadata: { location?: string; start_date?: string; target_end_date?: string } = {};
  try {
    metadata = JSON.parse(d.metadata_json || "{}");
  } catch {
    /* Old descriptors can lack project metadata. */
  }
  return [
    d.name || d.display_name || d.member_name || people.value.get(f.entity_id)?.label || f.entity_id,
    d.role && name(d.role),
    d.stewardship && name(d.stewardship),
    d.disabled_at && t("Disabled", "已停用"),
    d.visibility === "open" ? t("Open project", "公开项目") : d.visibility && name(d.visibility),
    d.location,
    metadata?.location,
    metadata?.start_date,
    metadata?.target_end_date,
    d.team?.join("、"),
    d.description,
  ]
    .filter(Boolean)
    .join(" · ");
}
const keys = computed(() => [...new Set(details.value.flatMap((d) => Object.keys(d.data)))]);
let seq = 0,
  turn = 0;
async function query(params: Record<string, unknown>) {
  const { result } = await invokeCommand<Snapshot>("history.inspect", { project_id: props.projectId, ...params });
  if (!result) throw Error(t("No history available.", "未获取到历史。"));
  return result;
}
function message(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
async function load(fresh = true, offset = 0) {
  const token = ++seq;
  turn++;
  reading.value = false;
  selected.value = "";
  details.value = [];
  busy.value = true;
  error.value = "";
  try {
    let params = active.value;
    if (fresh || !params) {
      if ((!until.value && !now.value) || (mode.value === "period" && !from.value))
        throw Error(t("Choose both dates.", "请填写完整时间。"));
      const end = now.value ? new Date() : new Date(until.value + "Z");
      const begin = mode.value === "period" ? new Date(from.value + "Z") : null;
      if (begin && begin > end) throw Error(t("The start must precede the end.", "起始时间不能晚于结束时间。"));
      params = { clock: clock.value, until: end.toISOString(), ...(begin ? { from: begin.toISOString() } : {}) };
    }
    const data = await query({
      ...params,
      include_sources: fresh,
      offset,
      search: fresh ? "" : search.value.trim(),
      changes_only: !fresh && !!params.from && changes.value,
    });
    if (token !== seq) return;
    if (fresh) {
      moduleIds.value = data.modules ?? [];
      streams.value = data.streams;
      search.value = "";
      changes.value = false;
      if (now.value || !years.value.length || params.clock !== active.value?.clock) {
        const first = Number(data.summary.earliest?.slice(0, 4)),
          last = Number(data.summary.latest?.slice(0, 4));
        years.value =
          first && last && last - first < 24 ? Array.from({ length: last - first + 1 }, (_, i) => first + i) : [];
        if (!from.value && data.summary.earliest) from.value = data.summary.earliest.slice(0, 10) + "T00:00:00";
      }
      until.value = data.until.slice(0, -1).replace(/\.000$/, "");
    }
    active.value = params;
    snapshot.value = data;
    page.value = offset;
  } catch (e) {
    if (seq === token) {
      error.value = message(e);
      snapshot.value = undefined;
      streams.value = [];
      moduleIds.value = [];
    }
  } finally {
    if (seq === token) busy.value = false;
  }
}
function year(y: number) {
  mode.value = "period";
  from.value = y + "-01-01T00:00:00";
  until.value = y === new Date().getUTCFullYear() ? stamp() : y + "-12-31T23:59:59.999";
  now.value = false;
  void load();
}
function current() {
  mode.value = "instant";
  now.value = true;
  void load();
}
function switchClock(key: string) {
  clock.value = key;
  void load();
}
async function inspect(r: Revision) {
  const token = ++turn;
  details.value = [];
  error.value = "";
  if (selected.value === r.record_id) {
    selected.value = "";
    reading.value = false;
    return;
  }
  selected.value = r.record_id;
  reading.value = true;
  try {
    const result = await query({ ...active.value, record_id: r.record_id });
    if (token === turn) details.value = result.details;
  } catch (e) {
    if (token === turn) error.value = message(e);
  } finally {
    if (token === turn) reading.value = false;
  }
}
onMounted(() => {
  const date = props.initialTime;
  if (date && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(date) && Number.isFinite(Date.parse(date))) {
    now.value = false;
    until.value = date.slice(0, -1);
    view.value = "modules";
  }
  void load();
});
</script>
<template>
  <section class="tm" data-private-visual data-private>
    <header class="page-header">
      <div>
        <h1 class="editorial-title">{{ t("Project history and comparison", "项目历史与对比") }}</h1>
        <p>
          {{
            clock === "effective"
              ? t(
                  "Compare changes by when they happened, including work logged later.",
                  "按发生时间对比项目变化，包含后来补录的研究。",
                )
              : t("See what the platform had recorded by the selected time.", "只看所选时刻平台已经留存的内容。")
          }}
        </p>
      </div>
      <SegmentedTabs
        :model-value="clock"
        @update:model-value="switchClock"
        :tabs="clocks"
        layout-id="history-clock"
      />
    </header>
    <div class="tm-sheet">
      <form class="tm-row" @submit.prevent="enterWorld">
        <SegmentedTabs v-model="mode" :tabs="modes" layout-id="history-mode" />
        <label v-if="mode === 'period'"
          >{{ t("From", "从") }} <input v-model="from" type="datetime-local" step="1" required
        /></label>
        <label
          >{{ t("Through", "截至") }}
          <input v-model="until" type="datetime-local" step="0.001" required @input="now = false"
        /></label>
        <small>UTC</small>
        <button class="btn btn-secondary" :disabled="busy" type="button" @click="load()">
          {{ t("Preview", "预览") }}
        </button>
        <button class="btn btn-primary" :disabled="busy" data-testid="enter-world" type="submit">
          <History :size="15" />{{ t("Enter workspace", "进入这一刻") }}
        </button>
      </form>
      <div class="tm-axis tm-row">
        <button
          v-for="y in years"
          :key="y"
          type="button"
          :aria-pressed="!now && active?.from?.startsWith(y + '-01-01') && active?.until.startsWith(y + '-')"
          @click="year(y)"
        >
          {{ y }}
        </button>
        <button type="button" @click="current" :aria-pressed="now">{{ t("Now", "现在") }}</button>
      </div>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="busy" role="status">{{ t("Reading history…", "读取历史中…") }}</p>
    <template v-else-if="snapshot && active">
      <div class="tm-row tm-summary">
        <strong
          >{{ t("Read only", "只读") }} · {{ active.from ? time(active.from) + " → " : ""
          }}{{ time(snapshot.until) }} UTC</strong
        >
        <span v-if="period"
          >{{ snapshot.summary.previous.toLocaleString() }} → {{ snapshot.summary.total.toLocaleString() }}
          {{ t("records", "条记录") }} · {{ t("Added", "新增") }} {{ snapshot.summary.added }} ·
          {{ t("Revised", "修订") }} {{ snapshot.summary.updated }} · {{ t("Versions written", "版本数") }}
          {{ snapshot.summary.edits }}</span
        >
        <span v-else
          >{{ snapshot.summary.total.toLocaleString() }} {{ t("records", "条记录") }}
          <template v-for="(v, k) in snapshot.summary.states" :key="k">
            · {{ name(String(k)) }} {{ v.toLocaleString() }}
          </template></span
        >
      </div>
      <p v-if="milestone && (!project || view === 'modules')" class="tm-sub">
        {{ t("Teaching simulation", "教学模拟") }} · {{ milestone.document.name }} ·
        {{ milestone.document.location }}
      </p>
      <SegmentedTabs v-model="view" :tabs="tabs" layout-id="history-focus" />
      <template v-if="view === 'records'">
        <form class="tm-row tm-search" @submit.prevent="load(false)">
          <input
            v-model="search"
            type="search"
            :aria-label="t('Search historical records', '检索历史记录')"
            :placeholder="t('Title, protocol, status or record ID…', '标题、方案、状态或记录号…')"
            maxlength="160"
          />
          <label v-if="period"
            ><input v-model="changes" type="checkbox" @change="load(false)" />
            {{ t("Changes only", "仅看变化") }}</label
          >
          <button class="btn btn-secondary" type="submit">{{ t("Search", "搜索") }}</button>
          <small
            >{{ snapshot.matched ? page + 1 : 0 }}–{{ page + snapshot.items.length }} /
            {{ snapshot.matched }}</small
          >
          <button
            class="btn btn-secondary btn-sm"
            type="button"
            :disabled="!page"
            :aria-label="t('Previous', '上一页')"
            @click="load(false, page - 50)"
          >
            ←
          </button>
          <button
            class="btn btn-secondary btn-sm"
            type="button"
            :disabled="page + 50 >= snapshot.matched"
            :aria-label="t('Next', '下一页')"
            @click="load(false, page + 50)"
          >
            →
          </button>
        </form>
        <div class="tm-sheet">
          <p v-if="!snapshot.items.length">
            {{ t("No matching records by this time.", "此时还没有匹配的记录。") }}
          </p>
          <article v-for="r in snapshot.items" :key="r.record_id">
            <button class="tm-record" type="button" :aria-expanded="selected === r.record_id" @click="inspect(r)">
              <span
                ><strong>{{ r.title || r.record_id }}</strong
                ><small>{{ r.protocol_id }} · v{{ r.protocol_version }} · {{ r.record_id.slice(-8) }}</small></span
              >
              <span
                >{{ name(r.lifecycle_state) }} ·
                {{
                  r.previous_revision && r.previous_revision !== r.revision
                    ? "r" + r.previous_revision + " → "
                    : ""
                }}r{{ r.revision }} <small v-if="period">{{ name(r.change) }}</small></span
              >
              <span
                >{{ time(r.at) }}
                <small>{{
                  selected === r.record_id ? t("Collapse", "收起") : t("Read revision", "查看版本")
                }}</small></span
              >
            </button>
            <div v-if="selected === r.record_id" class="tm-details">
              <p v-if="reading">{{ t("Reading…", "加载中…") }}</p>
              <table v-else>
                <thead>
                  <tr>
                    <th>{{ t("Field", "字段") }}</th>
                    <th v-for="d in details" :key="d.revision">r{{ d.revision }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="k in keys"
                    :key="k"
                    :class="{
                      changed: details.length > 1 && show(details[0]?.data[k]) !== show(details[1]?.data[k]),
                    }"
                  >
                    <th>{{ k }}</th>
                    <td v-for="d in details" :key="d.revision">{{ show(d.data[k]) }}</td>
                  </tr>
                </tbody>
              </table>
              <small>{{ r.record_id }}</small>
            </div>
          </article>
        </div>
      </template>
      <div v-else-if="view === 'project'" class="tm-sheet tm-pane">
        <h2>{{ t("Lab & project at the cutoff", "截止时的组织与项目") }}</h2>
        <p v-if="lab">{{ name("lab") }} · {{ describe(lab) }}</p>
        <p v-if="project">{{ name("project") }} · {{ describe(project) }}</p>
        <p v-if="others.length">
          {{ t("Other projects in this lab", "当时组织内的其他项目") }} ·
          {{ others.map((f) => f.name).join("、") }}
        </p>
        <p v-if="!lab || !project">
          {{
            t(
              "No saved organization or project snapshot for the missing fields. Capture starts when history is enabled.",
              "未留存的组织或项目资料无法追溯。系统从启用历史功能起保存变更。",
            )
          }}
        </p>
        <p v-if="milestone" class="tm-sub">
          {{ t("Simulated snapshot", "模拟快照") }} · {{ describe(milestone) }}
        </p>
        <p v-if="!snapshot.admin">
          {{ t("Lab membership history is limited to admins.", "实验室成员历史仅管理员可见。") }}
        </p>
        <h2 v-if="roster.length">
          {{ t("Project members", "项目成员") }} · {{ roster.filter((r) => r.kind === "principal").length }}
          <template v-if="snapshot.admin">
            / {{ t("Lab members", "实验室成员") }} ·
            {{ roster.filter((r) => r.kind === "member").length }}</template
          >
        </h2>
        <template v-if="people.size">
          <div class="tm-event tm-person">
            <small>{{ t("Name", "姓名") }}</small>
            <small v-if="snapshot.admin">{{ t("Lab role", "实验室角色") }}</small>
            <small>{{ t("Project role", "项目职责") }}</small>
          </div>
          <div v-for="p in people.values()" :key="p.id" class="tm-event tm-person">
            <strong>{{ p.label || p.id }}</strong>
            <span v-if="snapshot.admin">{{ p.role ? name(p.role) : "—" }}</span>
            <span>{{ p.duty ? name(p.duty) : "—" }}</span>
          </div>
        </template>
        <h2>{{ period ? t("Changes in the period", "期间变动") : t("Saved history", "已留存的历史") }}</h2>
        <p v-if="!edits.length">{{ t("No saved changes.", "没有留存的变动。") }}</p>
        <div v-for="(f, i) in edits" :key="i" class="tm-event">
          <small>{{ time(f.occurred_at) }} · {{ name(f.action) }}</small
          ><span>{{ name(f.action === "simulation" ? "simulation" : f.kind) }} · {{ describe(f) }}</span>
        </div>
      </div>
      <div v-else>
        <div v-if="modules.length" class="tm-sheet">
          <p class="tm-sub">{{ t("Open a module at", "打开此时的项目模块") }} · {{ time(snapshot.until) }} UTC</p>
          <nav class="tm-modules" :aria-label="t('Project modules', '项目模块')">
            <a v-for="m in modules" :key="m.id" :href="m.href">{{ m.label }}</a>
          </nav>
        </div>
        <h2 v-if="streams.length">{{ t("Event summaries", "事件摘要") }}</h2>
        <p v-if="!streams.length && !modules.length">{{ t("No modules available.", "暂无可用模块。") }}</p>
        <details
          v-for="s in streams"
          :key="s.id || s.title"
          class="tm-sheet tm-stream"
          :open="s.items.length <= 50 || s.items.some((e) => e.at === snapshot?.until)"
        >
          <summary>
            {{ t(s.title, s.title_zh || s.title) }} ·
            {{ s.available ? s.items.length : t("Unavailable", "不可用") }}
            <small v-if="period">{{ s.changes.length }} {{ t("events", "次变动") }}</small>
          </summary>
          <p v-if="s.undated">
            {{ s.undated }} {{ t("events without this timestamp were omitted.", "条事件缺少此时间戳，已排除。") }}
          </p>
          <details v-if="s.changes.length" class="tm-events">
            <summary>{{ t("Show all changes in this period", "展开期间所有变动") }}</summary>
            <div v-for="(e, i) in s.changes" :key="i" class="tm-event">
              <small>{{ time(e.at) }}</small
              ><span>{{ e.name }} · {{ t(e.state, e.state_zh || e.state) }} · {{ e.detail }}</span>
            </div>
          </details>
          <div
            v-for="e in s.items"
            :key="e.id"
            class="tm-event"
            :class="{ current: Date.parse(e.at) === Date.parse(snapshot.until) }"
          >
            <small>{{ time(e.at) }}</small
            ><span
              ><strong>{{ e.name }}</strong
              ><small>{{ e.detail }}</small></span
            ><span :class="{ changed: e.changed }"
              >{{ e.previous && e.previous !== e.state ? t(e.previous, e.previous_zh || e.previous) + " → " : ""
              }}{{ t(e.state, e.state_zh || e.state) }}</span
            >
          </div>
        </details>
      </div>
    </template>
  </section>
</template>

<style scoped>
.tm {
  container-type: inline-size;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
  font-size: 14px;
}
.tm-sheet {
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  border-radius: var(--radius-md);
  overflow: hidden;
  padding: 0 18px;
  margin: 14px 0;
}
.tm-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 14px;
  padding: 14px 0;
}
.tm-row label {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  color: var(--text-secondary);
}
.tm-row input:not([type="checkbox"]) {
  min-width: 0;
  border: 1px solid var(--border-default);
  height: 36px;
  padding: 0 10px;
  background: var(--bg-surface);
  color: inherit;
  max-width: 100%;
  font-size: 13px;
  border-radius: var(--radius-control);
}
.tm-modules {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(155px, 100%), 1fr));
  gap: 4px 16px;
  padding: 0 0 14px;
}
.tm-modules a {
  color: var(--text-primary);
  text-decoration: none;
  font-weight: 500;
  padding: 8px 0;
  border-top: 1px solid var(--border-subtle);
}
.tm-modules a:hover,
.tm-modules a:focus-visible {
  color: var(--accent-teal);
  text-decoration: underline;
}
.tm-axis {
  border-top: 1px solid var(--border-subtle);
  padding: 0;
  gap: 0;
  flex-wrap: nowrap;
  overflow-x: auto;
  scrollbar-width: thin;
}
.tm-axis button {
  flex: 1 0 68px;
  position: relative;
  padding: 18px 4px 11px;
  border: 0;
  background: repeating-linear-gradient(to right, var(--border-default) 0 1px, transparent 1px 8.3333%) top left /
    100% 5px no-repeat;
  cursor: pointer;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
}
.tm-axis button::after {
  content: "";
  position: absolute;
  left: 50%;
  top: 0;
  width: 1px;
  height: 12px;
  background: currentColor;
}
.tm-axis button:hover,
.tm-axis button[aria-pressed="true"] {
  background-color: var(--bg-subtle);
  color: var(--accent-teal);
  font-weight: 600;
}
.tm-axis button[aria-pressed="true"]::after {
  width: 3px;
  border-radius: 0 0 2px 2px;
}
.tm-summary {
  justify-content: space-between;
  padding: 5px 0 14px;
}
.tm-sub {
  color: var(--text-secondary);
  line-height: 1.6;
  margin: 8px 0 14px;
}
.tm-search input[type="search"] {
  flex: 1 1 240px;
}
.tm-search + .tm-sheet {
  margin-top: 0;
}
.tm-record,
.tm-event {
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(108px, 18%) 152px;
  gap: 12px;
  align-items: center;
  text-align: left;
  background: transparent;
  border: 0;
  color: inherit;
  font: inherit;
  padding: 14px 0;
  overflow-wrap: anywhere;
}
.tm-record {
  cursor: pointer;
}
.tm-record:hover,
.tm-record[aria-expanded="true"],
.tm-details {
  background: var(--paper-warm);
}
article + article,
.tm-event {
  border-top: 1px solid var(--border-subtle);
}
.tm small {
  color: var(--text-secondary);
  font-size: 12px;
  display: block;
  line-height: 1.6;
}
.tm-record small {
  margin-top: 4px;
}
.tm-details {
  padding: 0 14px 12px;
}
.tm-details table {
  width: 100%;
  table-layout: fixed;
  overflow-wrap: anywhere;
  text-align: left;
  font-size: 13px;
}
.tm-details th,
.tm-details td {
  padding: 7px;
  white-space: pre-wrap;
  border-top: 1px solid var(--border-subtle);
}
.tm-details th:first-child {
  width: 24%;
}
.changed,
.tm-stream summary small {
  color: var(--accent-teal);
  font-weight: 600;
}
.tm-stream summary {
  display: flex;
  gap: 12px;
  align-items: center;
  cursor: pointer;
  font-weight: 600;
  padding: 14px 0;
}
.tm-stream summary:before {
  content: "+";
}
.tm-stream[open] > summary:before,
.tm-events[open] > summary:before {
  content: "−";
}
.tm-event.tm-person {
  grid-template-columns: minmax(0, 1fr) minmax(70px, 21%) minmax(72px, 22%);
  padding: 9px 0;
}
.tm-event.current {
  background: var(--paper-anodized);
  box-shadow: inset 3px 0 var(--accent-teal);
  padding-inline: 10px;
}
.tm-event {
  grid-template-columns: 164px minmax(0, 1fr) auto;
  line-height: 1.6;
  font-size: 13px;
}
.tm-pane h2 {
  font: 600 20px/1.4 var(--font-editorial);
  margin: 18px 0 10px;
}
.tm-pane p {
  line-height: 1.65;
  margin: 10px 0;
}
.tm [role="alert"] {
  color: var(--danger);
}
@container (max-width:660px) {
  .tm-record,
  .tm-event {
    grid-template-columns: 1fr;
    gap: 4px;
  }
  .tm-record small {
    display: inline;
    margin-left: 6px;
  }
  .tm-details {
    padding: 0;
  }
  .tm-sheet {
    padding: 0 12px;
  }
}
</style>
