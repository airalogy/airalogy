<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, useSlots, watch } from "vue";
import {
  choiceFilter, choiceMenuPresentation, choiceMenuWidth, mountFloatingPopover, nextChoiceIndex, type FloatingPopoverHandle,
} from "@airalogy/plugin-sdk-web";
import { Check, ChevronDown, ChevronsUpDown, Search, X } from "@lucide/vue";

export interface UiSelectOption {
  value: string | number;
  label: string;
  subtitle?: string;
  keywords?: string;
  badge?: string;
  badgeTone?: "neutral" | "success" | "warm" | "info";
  mono?: boolean;
  disabled?: boolean;
}

const props = withDefaults(
  defineProps<{
    modelValue: string | number | null | undefined;
    options: UiSelectOption[];
    placeholder?: string;
    searchPlaceholder?: string;
    searchable?: boolean | "auto";
    size?: "sm" | "md";
    variant?: "default" | "subtle" | "pill" | "navigation" | "inline";
    mono?: boolean;
    disabled?: boolean;
    ariaLabel?: string;
    testId?: string;
    align?: "left" | "right";
    minMenuWidth?: number;
    emptyText?: string;
  }>(),
  {
    placeholder: "Select…",
    searchPlaceholder: "Filter…",
    searchable: "auto",
    size: "md",
    variant: "default",
    mono: false,
    disabled: false,
    align: "left",
    minMenuWidth: 210,
    emptyText: "No matching options",
  },
);

const emit = defineEmits<{
  (e: "update:modelValue", value: string | number): void;
  (e: "open"): void;
  (e: "change", value: string | number): void;
}>();

const slots = useSlots();
const open = ref(false);
const query = ref("");
const activeIdx = ref(-1);
const triggerRef = ref<HTMLButtonElement | null>(null);
const menuRef = ref<HTMLElement | null>(null);
const searchRef = ref<HTMLInputElement | null>(null);
const listId = useId();
const activeId = computed(() => open.value && activeIdx.value >= 0 ? `${listId}-${activeIdx.value}` : undefined);
let popover: FloatingPopoverHandle | null = null;

const selectedOption = computed(() =>
  props.options.find((o) => String(o.value) === String(props.modelValue ?? "")),
);

const selectedLabel = computed(() => {
  const current = selectedOption.value;
  if (!current) return props.placeholder;
  const needsDetail = props.options.some((o) => o !== current && o.label === current.label);
  return needsDetail ? [current.label, current.subtitle, current.badge].filter(Boolean).join(" · ") : current.label;
});

const showSearch = computed(() => props.searchable === "auto"
  ? choiceMenuPresentation(props.options.length) === "combobox" || Boolean(query.value)
  : props.searchable,
);
const menuWidth = computed(() =>
  choiceMenuWidth(props.options, Math.max(props.minMenuWidth, showSearch.value ? 260 : 0), props.mono),
);

const filteredOptions = computed(() => {
  if (!query.value.trim()) return props.options;
  const match = choiceFilter(query.value);
  return props.options.filter((o) => match(o.label, o.subtitle, o.keywords, o.badge, o.value));
});

function revealActive() {
  menuRef.value?.querySelectorAll(".ui-select-opt")[activeIdx.value]?.scrollIntoView?.({ block: "nearest" });
}

function resetHighlight(key?: string) {
  const list = filteredOptions.value;
  activeIdx.value = query.value.trim()
    ? list.findIndex((option) => !option.disabled)
    : list.findIndex((option) => option === selectedOption.value && !option.disabled);
  if (activeIdx.value < 0 && (key === "ArrowDown" || key === "ArrowUp")) {
    activeIdx.value = nextChoiceIndex(list, -1, key === "ArrowDown" ? 1 : -1);
  }
  const scroll = menuRef.value?.querySelector(".ui-select-list");
  if (scroll) scroll.scrollTop = 0;
  revealActive();
}

// Track values, including in-place edits, so an incoming row cannot inherit a removed row's highlight.
const enabledValues = computed(() => open.value
  ? filteredOptions.value.map((option) => option.disabled ? undefined : option.value)
  : [],
);
watch([query, enabledValues], ([text, values], [previousText, previousValues]) => {
  if (!open.value || !popover) return;
  popover.reposition();
  const highlighted = previousValues[activeIdx.value];
  if (text !== previousText || highlighted === undefined) {
    resetHighlight();
  } else {
    activeIdx.value = values.indexOf(highlighted);
    revealActive();
  }
}, { flush: "post" });

watch(showSearch, () => {
  if (open.value && popover) (searchRef.value ?? triggerRef.value)?.focus({ preventScroll: true });
}, { flush: "post" });

watch(() => props.disabled, (disabled) => {
  if (disabled) closeMenu();
});

function onOutside(event: Event) {
  const path = event.composedPath();
  if (menuRef.value && path.includes(menuRef.value)) return;
  if (triggerRef.value && path.includes(triggerRef.value)) return;
  closeMenu();
}

function closeMenu(restoreFocus = false) {
  if (!open.value) return;
  open.value = false;
  document.removeEventListener("pointerdown", onOutside, true);
  document.removeEventListener("focusin", onOutside, true);
  popover?.close();
  popover = null;
  query.value = "";
  activeIdx.value = -1;
  if (restoreFocus) triggerRef.value?.focus({ preventScroll: true });
}

async function openMenu(key?: string) {
  if (props.disabled || open.value) return;
  open.value = true;
  emit("open");
  await nextTick();
  const anchor = triggerRef.value;
  const menu = menuRef.value;
  if (!open.value || !anchor || !menu) return;
  popover = mountFloatingPopover(anchor, menu, {
    host: menu.parentElement ?? document.body,
    minWidth: () => menuWidth.value,
    minSpaceBelow: slots.footer ? 280 : 240,
    align: props.align,
  });
  document.addEventListener("pointerdown", onOutside, true);
  document.addEventListener("focusin", onOutside, true);
  resetHighlight(key);
  (searchRef.value ?? anchor).focus({ preventScroll: true });
}

function toggleMenu() {
  if (open.value) closeMenu();
  else void openMenu();
}

function selectOption(opt: UiSelectOption) {
  if (opt.disabled || props.disabled) return;
  closeMenu(true);
  emit("update:modelValue", opt.value);
  emit("change", opt.value);
}

// Teleported menus are last in document order. Leave from the trigger so Tab resumes in the form.
function handleTab(event: KeyboardEvent) {
  if (!open.value || event.isComposing || !menuRef.value) return;
  const stops = Array.from(menuRef.value.querySelectorAll<HTMLElement>(
    "input:enabled, button:enabled, a[href], [tabindex='0']",
  )).filter((el) => el.tabIndex >= 0);
  const index = stops.indexOf(event.target as HTMLElement);
  const next = stops[index + (event.shiftKey ? -1 : 1)];
  if (next) {
    event.preventDefault();
    next.focus();
  } else {
    closeMenu(true);
  }
}

function handleKey(event: KeyboardEvent) {
  if (event.isComposing || props.disabled || event.ctrlKey || event.metaKey || event.altKey) return;
  const key = event.key;
  const trigger = event.currentTarget === triggerRef.value;
  if (key === "Escape" && open.value) {
    event.preventDefault();
    event.stopPropagation();
    closeMenu(true);
    return;
  }
  if (!["ArrowDown", "ArrowUp", "Enter"].includes(key) && !(trigger && key === " ")) return;
  event.preventDefault();
  event.stopPropagation();
  if (!open.value) {
    void openMenu(key);
    return;
  }
  const options = filteredOptions.value;
  if (key === "ArrowDown" || key === "ArrowUp") {
    activeIdx.value = nextChoiceIndex(options, activeIdx.value, key === "ArrowDown" ? 1 : -1);
    revealActive();
  } else {
    const target = options[activeIdx.value];
    if (target) selectOption(target);
  }
}

onBeforeUnmount(() => closeMenu());
</script>

<template>
  <div class="ui-select-root" :class="[`is-${size}`, `is-${variant}`]">
    <button
      ref="triggerRef"
      type="button"
      class="ui-select-trigger"
      :class="{ 'is-open': open, 'is-mono': mono || selectedOption?.mono }"
      role="combobox"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-controls="open ? listId : undefined"
      :aria-activedescendant="!showSearch ? activeId : undefined"
      :aria-label="ariaLabel"
      :aria-description="ariaLabel ? selectedLabel : undefined"
      :disabled="disabled"
      :data-testid="testId"
      :title="selectedLabel"
      @click="toggleMenu"
      @keydown="handleKey"
      @keydown.tab="handleTab"
    >
      <slot name="leading" />
      <span class="ui-select-label" :class="{ 'is-placeholder': !selectedOption }">
        <slot name="label">{{ selectedLabel }}</slot>
      </span>
      <span
        v-if="selectedOption?.badge && variant === 'pill'"
        class="ui-select-inline-dot"
        aria-hidden="true"
      />
      <ChevronsUpDown v-if="variant === 'navigation'" :size="14" class="ui-select-chevron" />
      <ChevronDown v-else :size="size === 'sm' ? 13 : 14" class="ui-select-chevron" :class="{ open }" />
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        ref="menuRef"
        class="ui-select-menu"
        :class="{ 'is-navigation': variant === 'navigation' }"
        popover="manual"
        @keydown.esc="handleKey"
        @keydown.tab="handleTab"
        :data-testid="testId ? `${testId}-menu` : undefined"
      >
        <div v-if="showSearch" class="ui-select-search">
          <Search :size="13" class="ui-select-search-icon" />
          <input
            ref="searchRef"
            v-model="query"
            type="text"
            class="ui-select-search-input"
            :placeholder="searchPlaceholder"
            :aria-label="searchPlaceholder"
            autocomplete="off"
            role="searchbox"
            :aria-controls="listId"
            :aria-activedescendant="activeId"
            @keydown="handleKey"
          />
          <button
            v-if="query"
            type="button"
            class="ui-select-search-clear"
            tabindex="-1"
            aria-label="Clear filter"
            @click="query = ''; searchRef?.focus()"
          >
            <X :size="12" />
          </button>
          <span v-if="variant !== 'navigation'" class="ui-select-search-count tabular" aria-live="polite">{{ filteredOptions.length }}/{{ options.length }}</span>
        </div>

        <div :id="listId" class="ui-select-list" role="listbox" tabindex="-1" :aria-label="ariaLabel || 'Options'">
          <div v-if="filteredOptions.length === 0" class="ui-select-empty" role="status">{{ emptyText }}</div>
          <button
            v-for="(opt, idx) in filteredOptions"
            :key="String(opt.value)"
            type="button"
            class="ui-select-opt"
            :class="{
              selected: String(opt.value) === String(modelValue ?? ''),
              highlighted: idx === activeIdx,
              disabled: opt.disabled,
            }"
            :id="`${listId}-${idx}`"
            role="option"
            tabindex="-1"
            :aria-selected="String(opt.value) === String(modelValue ?? '')"
            :disabled="opt.disabled"
            :data-option-value="String(opt.value)"
            :title="opt.subtitle ? `${opt.label} — ${opt.subtitle}` : opt.label"
            @click="selectOption(opt)"
          >
            <span class="ui-select-opt-main">
              <span class="ui-select-opt-row">
                <span class="ui-select-opt-label" :class="{ mono: mono || opt.mono }">{{ opt.label }}</span>
                <span
                  v-if="opt.badge"
                  class="ui-select-opt-badge"
                  :class="opt.badgeTone ? `tone-${opt.badgeTone}` : 'tone-neutral'"
                >
                  {{ opt.badge }}
                </span>
              </span>
              <span v-if="opt.subtitle" class="ui-select-opt-sub">{{ opt.subtitle }}</span>
            </span>
            <Check
              v-if="String(opt.value) === String(modelValue ?? '')"
              :size="14"
              class="ui-select-opt-check"
            />
          </button>
        </div>

        <div v-if="slots.footer" class="ui-select-footer">
          <slot name="footer" :close="closeMenu" />
        </div>
      </div>
    </Teleport>
  </div>
</template>
