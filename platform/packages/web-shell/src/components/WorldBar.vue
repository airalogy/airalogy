<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, shallowRef } from "vue";
import {
  CalendarRange,
  ChevronDown,
  ChevronUp,
  History,
  LockKeyhole,
  Maximize2,
  Mouse,
  Undo2,
  X,
} from "@lucide/vue";
import type { WorldTime } from "@airalogy/spec";
import { invokeCommand } from "../api.js";
import { provideWindowLanguage } from "../composables/useLanguage.js";
import { parseHashDeepLink } from "../composables/useShellNavigation.js";
import { timeWheel } from "../utils/timeWheel.js";
import WorldWindow from "./WorldWindow.vue";
import { previousDates, shiftDay } from "../utils/timeScale.js";
import { travel, worldUrl, type WorldPage, type WorldView } from "../world.js";
import WorldRuler from "./WorldRuler.vue";
import WorldTimePicker from "./WorldTimePicker.vue";

const props = defineProps<{
  time?: WorldTime;
  lab?: string;
  project?: string;
  viewer?: string;
  createdAt?: string;
  canInspect?: boolean;
}>();
const emit = defineEmits<{ close: []; inspect: [] }>();
const page = shallowRef<WorldPage>();
const time = shallowRef(props.time);
const view = ref<WorldView>(
  props.time && new URLSearchParams(window.location.search).get("timeView") === "workspace"
    ? "workspace"
    : "stack",
);
const expanded = computed(() => view.value === "workspace");
const lang = provideWindowLanguage(computed(() => page.value?.language));
const lab = computed(() => page.value?.lab ?? props.lab);
const project = computed(
  () => page.value?.project ?? props.project ?? parseHashDeepLink(window.location.hash).params.project,
);
const t = (en: string, zh: string) => (lang.value.preferences.ui === "zh-CN" ? zh : en);
const now = shallowRef(new Date());
const current = computed(() => {
  const stamp = Date.parse(time.value?.until ?? "");
  return Number.isFinite(stamp) && stamp <= now.value.getTime() ? new Date(stamp) : now.value;
});
const readout = computed(() => {
  const utc = current.value.toISOString().slice(11, -1);
  // Day stops are inclusive. Keep them compact, but distinguish exact jumps
  // within the same minute, including sub-second cutoffs.
  if (utc === "23:59:59.999" || utc.endsWith(":00.000")) return utc.slice(0, 5);
  return utc.replace(/\.000$/, "");
});
const clock = computed(() => time.value?.clock ?? "effective");
const clockName = computed(() =>
  clock.value === "effective" ? t("Occurred", "发生时间") : t("Recorded", "入库时间"),
);
const day = computed(
  () =>
    new Intl.DateTimeFormat(t("en-US", "zh-CN"), {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
    }),
);
const picker = ref<InstanceType<typeof WorldTimePicker>>();
const dateButton = ref<HTMLButtonElement>();
const enterButton = ref<HTMLButtonElement>();
const browseButton = ref<HTMLButtonElement>();
type Activity = { summary: { earliest?: string; latest?: string }; items: { at: string }[] };
const recent = ref<Activity>();
const loading = ref(false);
// A live workspace has no historical day index. Read only when opening the chooser.
// During replay the embedded historical index is the sole source of activity dates.
watch(
  () => props.project,
  async (project, _, onCleanup) => {
    recent.value = undefined;
    if (props.time || !project) return;
    loading.value = true;
    let obsolete = false;
    onCleanup(() => {
      obsolete = true;
    });
    try {
      const { result } = await invokeCommand<Activity>("history.inspect", {
        project_id: project,
        clock: clock.value,
        until: now.value.toISOString(),
        include_sources: false,
      });
      if (!obsolete && result) recent.value = result;
    } catch {
      // Calendar navigation is available even without access to the record index.
    } finally {
      if (!obsolete) loading.value = false;
    }
  },
  { immediate: true },
);

const dates = computed(() => page.value?.dates ?? recent.value?.items.map((i) => i.at.slice(0, 10)) ?? []);
const first = computed(
  () => recent.value?.summary.earliest ?? page.value?.dates.at(-1) ?? page.value?.createdAt ?? props.createdAt,
);
const focus = computed(() =>
  recent.value?.summary.latest ? new Date(recent.value.summary.latest) : current.value,
);
// Never ask a historical workspace for a future index. Keep only the
// instants the user has already visited for reversing a wheel gesture.
const visited = shallowRef<Date[]>([]);
const forward = computed(() => visited.value.filter((date) => date > current.value).at(-1));
const earlier = computed(() => {
  const days = previousDates(current.value, dates.value, 2);
  // Exact stops can fall between recorded days. Reversing from the next
  // calendar day must also work when the original cutoff was mid-day.
  for (const date of visited.value) {
    if (date < current.value && !days.some((d) => +d === +date)) days.push(date);
  }
  return days.sort((a, b) => b.getTime() - a.getTime()).slice(0, 2);
});
const layers = computed(() => {
  const stack: { date: Date; depth: number; href: string }[] = [];
  function add(date: Date, depth: number) {
    const href = worldUrl(
      window.location.href,
      depth === 0 && time.value ? time.value : { until: date.toISOString(), clock: clock.value },
      lab.value,
      project.value,
    );
    stack.push({ date, depth, href });
  }
  // The same order across steps is important. Moving an iframe DOM node
  // would discard its isolated application and force a fresh load.
  // In the full workspace, mount just the selected document. Switching modules
  // there must not fetch a second or third copy of every plugin page.
  if (!expanded.value && forward.value) add(forward.value, -1);
  if (time.value) add(current.value, 0);
  if (!expanded.value && (time.value ? page.value : !loading.value))
    earlier.value.forEach((date, i) => add(date, i + 1));
  return stack;
});
function onPage(data: WorldPage) {
  if (!time.value) return;
  const url = new URL(window.location.href);
  const previousProject = project.value;
  url.hash = data.hash;
  const href = worldUrl(url.href, time.value, data.lab, data.project, undefined, view.value);
  if (href !== window.location.href) {
    if (page.value && data.hash !== page.value.hash) history.pushState(null, "", href);
    else history.replaceState(null, "", href);
  }
  if (data.project !== previousProject) visited.value = [];
  page.value = data;
}
function jump(date: Date, basis: WorldTime["clock"] = clock.value, target: WorldView = "stack") {
  const next = { until: date.toISOString(), clock: basis };
  if (!time.value || basis !== clock.value) {
    travel(next, lab.value, project.value, undefined, target);
    return;
  }
  const href = worldUrl(window.location.href, next, lab.value, project.value, undefined, target);
  if (target !== view.value) {
    view.value = target;
    nextTick(() => (expanded.value ? browseButton : enterButton).value?.focus({ preventScroll: true }));
  }
  // Expanding and collapsing the same instant must not add a time stop or
  // remount its document. A genuine change of instant is a browser history entry.
  if (+date === +current.value) {
    history.replaceState(null, "", href);
    return;
  }
  if (date > now.value) now.value = new Date();
  visited.value = [current.value, ...visited.value.filter((d) => +d !== +date && +d !== +current.value)].sort(
    (a, b) => b.getTime() - a.getTime(),
  );
  history.pushState(null, "", href);
  time.value = next;
}
function enter(date: Date, basis: WorldTime["clock"] = clock.value) {
  jump(date, basis, "workspace");
}
function step(direction: -1 | 1) {
  const destination = direction < 0 ? earlier.value[0] : (forward.value ?? shiftDay(current.value, 1));
  if (destination && destination <= now.value) jump(destination);
}
const scrollStack = timeWheel(step);
function wheel(event: WheelEvent) {
  if (!expanded.value) scrollStack(event);
}
function restoreLink() {
  // Navigation via browser history can also change lab, route and clock.
  // Let the new document revalidate the complete deep link and session.
  window.location.reload();
}
function leave() {
  if (props.time) travel(undefined, lab.value, project.value);
  else emit("close");
}
function shortcut(e: KeyboardEvent) {
  if (e.key !== "Escape" && e.key !== "Enter") return;
  if (e.defaultPrevented || e.isComposing || e.repeat || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
  const doc = (e.target as Node | null)?.ownerDocument ?? document;
  if (
    doc.querySelector("dialog[open]") ||
    e.composedPath().some((node) => {
      const el = node as HTMLElement;
      return el.isContentEditable || el.matches?.("input,textarea,select,[role=dialog],[role=menu],[popover]");
    })
  )
    return;
  if (e.key === "Escape") {
    if (expanded.value) jump(current.value);
    else if (!time.value) emit("close");
    else return;
  } else {
    if (expanded.value || !time.value || (e.target !== window && e.target !== doc.body && e.target !== doc))
      return;
    enter(current.value);
  }
  e.preventDefault();
}
onMounted(() => {
  window.addEventListener("wheel", wheel, { passive: false });
  window.addEventListener("keydown", shortcut);
  if (props.time) window.addEventListener("popstate", restoreLink);
  else dateButton.value?.focus({ preventScroll: true });
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", shortcut);
  window.removeEventListener("wheel", wheel);
  window.removeEventListener("popstate", restoreLink);
});
</script>

<template>
  <section
    class="time-scene"
    :class="{ 'is-open': expanded }"
    :aria-label="t('Time Machine', '时间机器')"
    data-testid="world-bar"
  >
    <header v-if="expanded" class="time-ribbon">
      <button
        ref="browseButton"
        type="button"
        data-testid="browse-time"
        :aria-label="t('Back to timeline', '返回时间轴')"
        :title="t('Back to timeline (Esc)', '返回时间轴（Esc）')"
        aria-keyshortcuts="Escape"
        @click="jump(current)"
      >
        <History :size="16" />
        <span>{{ t("Timeline", "时间轴") }}</span>
        <kbd>Esc</kbd>
      </button>
      <button
        type="button"
        class="time-instant"
        :title="t('Choose an exact time and clock', '选择精确时刻和时间类型')"
        aria-haspopup="dialog"
        @click="picker?.open()"
      >
        <LockKeyhole :size="13" />
        <span>{{ t("Read-only", "只读") }}</span>
        <span class="time-basis">{{ clockName }}</span>
        <time :datetime="current.toISOString()">
          <span class="time-long">{{ day.format(current) }}</span>
          <span class="time-short">{{ current.toISOString().slice(0, 10) }}</span>
          {{ readout }} UTC
        </time>
        <ChevronDown :size="14" />
      </button>
      <button
        type="button"
        data-testid="return-live"
        :aria-label="t('Return to now', '返回现在')"
        :title="t('Return to now', '返回现在')"
        @click="leave"
      >
        <Undo2 :size="16" /><span>{{ t("Return to now", "返回现在") }}</span>
      </button>
    </header>
    <template v-else>
      <div class="time-brand"><History :size="21" />{{ t("Time Machine", "时间机器") }}</div>
      <div
        class="time-gesture"
        :title="t('Alt + scroll anywhere to change time', '按住 Alt 可在页面内滚动切换时间')"
      >
        <Mouse :size="15" />{{ t("Scroll through time", "滚轮切换时间") }}
      </div>
    </template>
    <div class="time-stack" :aria-label="t('Workspace windows', '不同时间的工作区')" role="group">
      <TransitionGroup name="time-preview" :css="expanded" @before-leave="(el) => el.setAttribute('inert', '')">
        <WorldWindow
          v-for="layer in layers"
          :key="layer.date.toISOString()"
          :href="layer.href"
          :viewer="viewer ?? ''"
          :depth="layer.depth"
          :label="day.format(layer.date)"
          @activate="enter(layer.date)"
          @page="onPage"
          @wheel-step="wheel"
          @shortcut="shortcut"
        />
      </TransitionGroup>
      <!-- The live shell is inert. Shield the covered parts of the previews from pointer events. -->
      <div v-if="!time" class="time-live-cover" aria-hidden="true" />
    </div>
    <template v-if="!expanded">
      <div class="time-stepper">
        <button
          type="button"
          :aria-label="t('Previous day', '前一天')"
          :title="t('Previous day', '前一天')"
          @click="jump(shiftDay(current, -1))"
        >
          <ChevronUp />
        </button>
        <button
          type="button"
          :aria-label="t('Next day', '后一天')"
          :title="t('Next day', '后一天')"
          :disabled="shiftDay(current, 1) > now"
          @click="jump(shiftDay(current, 1))"
        >
          <ChevronDown />
        </button>
      </div>
      <WorldRuler :now="now" :focus="focus" :first="first" :historical="!!time" @jump="enter" />
      <div class="time-footer">
        <div v-if="time" class="time-state">
          <LockKeyhole :size="14" />{{ t("Read-only", "只读") }}<span>·</span>{{ clockName }}
        </div>
        <button
          v-else-if="canInspect"
          class="time-inspect"
          type="button"
          :aria-label="t('Project history and comparison', '项目历史与对比')"
          @click="emit('inspect')"
        >
          <CalendarRange :size="17" /><span>{{ t("Project history and comparison", "项目历史与对比") }}</span>
        </button>
        <button
          type="button"
          ref="dateButton"
          class="time-date"
          aria-haspopup="dialog"
          :title="t('Choose an exact time and clock', '选择精确时刻和时间类型')"
          @click="picker?.open()"
        >
          <span>{{ time ? day.format(current) : t("Now", "现在") }}</span>
          <small
            ><span v-if="time">{{ t("Read-only", "只读") }} · </span
            >{{ time ? readout + " UTC" : t("Choose a time", "选择时刻") }}</small
          >
          <ChevronUp :size="15" />
        </button>
        <div class="time-actions">
          <button
            type="button"
            class="time-exit"
            :data-testid="time ? 'return-live' : 'close-time'"
            :aria-label="time ? t('Return to now', '返回现在') : t('Cancel', '取消')"
            :title="time ? t('Return to now', '返回现在') : t('Cancel', '取消')"
            @click="leave"
          >
            <Undo2 v-if="time" :size="16" /><X v-else :size="16" />
            <span>{{ time ? t("Return to now", "返回现在") : t("Cancel", "取消") }}</span>
          </button>
          <button
            v-if="time"
            ref="enterButton"
            class="time-enter"
            data-testid="enter-time"
            type="button"
            :aria-label="t('Open workspace', '进入这一刻')"
            :title="t('Open the selected workspace (Enter)', '展开此刻的工作区（Enter）')"
            aria-keyshortcuts="Enter"
            @click="enter(current)"
          >
            <Maximize2 :size="15" />
            <span>{{ t("Open workspace", "进入这一刻") }}</span>
            <span class="time-enter-short">{{ t("Open", "进入") }}</span>
          </button>
        </div>
      </div>
    </template>
    <WorldTimePicker ref="picker" :time="time" @jump="enter" />
  </section>
</template>
