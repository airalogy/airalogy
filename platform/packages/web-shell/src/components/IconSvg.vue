<script setup lang="ts">
import { computed, type Component } from "vue";
import {
  Activity,
  Boxes,
  Wallet,
  Workflow,
  BookOpen,
  CalendarDays,
  Circle,
  FileCode2,
  FlaskConical,
  FolderKanban,
  FolderOpen,
  Gauge,
  GitBranch,
  Home,
  History,
  Microscope,
  Truck,
  Inbox,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  LineChart,
  Mail,
  MapPin,
  Paperclip,
  Plus,
  Presentation,
  Puzzle,
  Table2,
  Users,
  Wrench,
} from "@lucide/vue";

const props = defineProps<{ name: string; size?: number }>();

const ICON_MAP: Record<string, Component> = {
  home: Home,
  history: History,
  microscope: Microscope,
  truck: Truck,
  "flask-conical": FlaskConical,
  boxes: Boxes,
  wallet: Wallet,
  workflow: Workflow,
  "file-code": FileCode2,
  table: Table2,
  "chart-line": LineChart,
  "book-open": BookOpen,
  "calendar-text": CalendarDays,
  calendar: CalendarDays,
  flask: FlaskConical,
  "folder-kanban": FolderKanban,
  "folder-open": FolderOpen,
  gauge: Gauge,
  "git-branch": GitBranch,
  inbox: Inbox,
  key: KeyRound,
  "layout-dashboard": LayoutDashboard,
  "layout-grid": LayoutGrid,
  mail: Mail,
  map: MapPin,
  paperclip: Paperclip,
  presentation: Presentation,
  puzzle: Puzzle,
  activity: Activity,
  plus: Plus,
  users: Users,
  wrench: Wrench,
};

const resolvedIcon = computed(() => ICON_MAP[props.name] ?? Circle);
</script>

<template>
  <component
    :is="resolvedIcon"
    :size="size ?? 16"
    :stroke-width="1.75"
    style="flex-shrink: 0"
  />
</template>
