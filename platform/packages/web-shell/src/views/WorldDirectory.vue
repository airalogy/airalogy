<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ArrowRight } from "@lucide/vue";
import { fetchLabDirectory, type LabPreview, type ProjectSummary, type UiBootstrapPayload } from "../api.js";
import { useLanguage } from "../composables/useLanguage.js";
import { travel } from "../world.js";

const props = defineProps<{
  world: NonNullable<UiBootstrapPayload["world"]>;
  lab: string;
  project: ProjectSummary | null;
  view: string;
  label: string;
}>();
const emit = defineEmits<{ (e: "open", id: string): void }>();
const labs = ref<LabPreview[]>([]);
const failure = ref(false);
onMounted(async () => {
  if (props.view !== "labs" && props.view !== "admin") return;
  try {
    labs.value = (await fetchLabDirectory()).filter((l) => l.id !== props.lab);
  } catch {
    failure.value = true;
  }
});
const lang = useLanguage();
const t = (en: string, zh: string) => (lang.value.preferences.ui === "zh-CN" ? zh : en);
const years = computed(() => {
  const groups = new Map<string, NonNullable<ProjectSummary["days"]>>();
  for (const day of props.project?.days ?? []) {
    const year = day.date.slice(0, 4);
    const days = groups.get(year) ?? [];
    days.push(day);
    groups.set(year, days);
  }
  return [...groups];
});
const peak = computed(() => props.project?.days?.reduce((max, d) => Math.max(max, d.count), 1) ?? 1);
const labelDate = computed(
  () =>
    new Intl.DateTimeFormat(t("en-US", "zh-CN"), {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
    }),
);
</script>
<template>
  <section data-private class="world-directory">
    <template v-if="!world.projects.length && view !== 'labs' && view !== 'admin'">
      <h1 class="editorial-title">{{ t("No projects at this time", "这个时刻还看不到项目") }}</h1>
      <p>
        {{
          world.clock === "recorded"
            ? t(
                "No project had been logged yet. Select the date and choose Occurred to see backdated work.",
                "平台此时还没有这些项目的入库记录。点击日期，切换到「发生时间」可查看后来补录的研究。",
              )
            : t(
                "There is no project evidence here yet. Choose a later time.",
                "没有足以还原项目的资料。可以把时间往后调。",
              )
        }}
      </p>
    </template>
    <template v-else-if="view === 'labs' || view === 'admin'">
      <h1 class="editorial-title">{{ world.lab?.name || t("Lab history", "实验室历史") }}</h1>
      <p v-if="!world.lab">{{ t("The lab name was not yet recorded.", "当时的实验室名称没有留档。") }}</p>
      <article class="card" v-for="p in world.projects" :key="p.project_id">
        <button class="btn btn-secondary" @click="emit('open', p.project_id)">{{ p.name }} ↗</button>
        <p>{{ p.metadata?.location }} · {{ p.record_count }} {{ t("records", "条记录") }}</p>
        <p v-if="p.team?.length">
          {{ p.simulation ? t("Reconstructed team", "模拟团队") : t("Project team", "项目成员") }} ·
          {{ p.team.map((m) => m.name).join(" · ") }}
        </p>
      </article>
      <h2>{{ t("Lab members", "实验室成员") }}</h2>
      <p v-if="!world.members.length">
        {{ t("No archived membership list is available to you here.", "此时没有可查看的实验室成员名册。") }}
      </p>
      <p v-for="(m, i) in world.members" :key="i">
        {{ m.name || t("Name unavailable", "姓名未留档") }} · {{ m.role }}
      </p>
      <h2 v-if="labs.length">{{ t("Other labs at this time", "同一时刻的其他实验室") }}</h2>
      <p v-if="failure">{{ t("Unable to load other labs.", "暂时无法读取其他实验室。") }}</p>
      <article class="card" v-for="l in labs" :key="l.id">
        <button
          type="button"
          class="btn btn-secondary"
          @click="travel({ clock: world.clock, until: world.until }, l.id, l.projects[0]?.project_id, 'labs')"
        >
          {{ l.name || l.projects[0]?.name || t("Lab history", "实验室历史") }} ↗
        </button>
        <p>{{ l.projects.map((p) => p.name).join(" · ") }}</p>
      </article>
    </template>
    <template v-else-if="!project">
      <h1 class="editorial-title">{{ t("Project not yet available", "此时还看不到这个项目") }}</h1>
      <p>
        {{ t("Move forward in time or choose another project.", "可以选择较晚的日期，或查看其他项目。") }}
      </p>
    </template>
    <template v-else-if="view === 'project_history'">
      <h1 class="editorial-title">{{ t("Project history", "项目历史") }}</h1>
      <p v-if="years.length">
        {{
          t(
            "Choose a day to open its workspace, or click the date for an exact time.",
            "选一天查看当时的工作区，或点击日期指定时刻。",
          )
        }}
      </p>
      <p v-else>{{ t("No records yet at this time.", "此时还没有实验记录。") }}</p>
      <section class="calendar tabular" v-for="[year, days] of years" :key="year">
        <h2 class="editorial-title">{{ year }}</h2>
        <div>
          <button
            type="button"
            v-for="day of days"
            :key="day.date"
            :title="day.date"
            @click="travel({ until: day.until, clock: world.clock }, lab, project.project_id, 'overview')"
          >
            <time :datetime="day.date">{{ labelDate.format(new Date(day.date)) }}</time>
            <span class="activity"><i :style="{ width: (100 * day.count) / peak + '%' }" /></span>
            <span>{{ day.count.toLocaleString() }} {{ t("entries", "条记录") }}</span>
            <ArrowRight :size="15" />
          </button>
        </div>
      </section>
    </template>
    <template v-else>
      <h1 class="editorial-title">{{ label }}</h1>
      <p>
        {{
          t(
            "This module has no historical view. Current data is hidden during replay.",
            "这个模块暂时无法还原当时的状态，回溯期间已隐藏实时内容。",
          )
        }}
      </p>
      <button v-if="project" class="btn btn-secondary" @click="emit('open', project.project_id)">
        {{ t("Project overview", "项目概览") }} ↗
      </button>
    </template>
  </section>
</template>
<style scoped>
.world-directory p {
  line-height: 1.75;
  color: var(--text-secondary);
  margin: 12px 0 20px;
}
.card {
  padding: 20px;
  margin: 16px 0;
}
.card p:last-child {
  margin-bottom: 0;
}
.calendar {
  margin-top: 22px;
  display: grid;
  grid-template-columns: minmax(62px, 12%) 1fr;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  padding: 10px clamp(12px, 3cqi, 24px);
  border-radius: var(--radius-md);
}
.calendar h2 {
  font-size: 23px;
  margin: 8px 0;
}
.calendar button {
  background: transparent;
  display: flex;
  width: 100%;
  gap: 14px;
  align-items: center;
  cursor: pointer;
  padding: 12px 6px;
  font: inherit;
  font-size: 13px;
  border: 0;
  color: var(--text-secondary);
}
.calendar button + button {
  border-top: 1px solid var(--border-subtle);
}
.calendar time {
  min-width: 72px;
  text-align: left;
  font-weight: 550;
  color: var(--text-primary);
}
.calendar button:hover {
  background: var(--bg-subtle);
  color: var(--accent-teal);
}
.activity {
  flex: 1;
  border-radius: 2px;
  background: var(--paper-anodized);
  margin-right: 3%;
}
.activity i {
  display: block;
  height: 3px;
  border-radius: inherit;
  min-width: 3px;
  background: var(--accent-teal);
}
@container (max-width:470px) {
  .calendar {
    grid-template-columns: 1fr;
  }
  .calendar h2 {
    margin-bottom: 0;
  }
  .calendar button {
    gap: 8px;
    padding-inline: 0;
  }
}
</style>
