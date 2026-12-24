<script setup lang="ts">
import { computed, ref } from 'vue'
import type { AimdFieldType, AimdToolbarOptions, MdToolbarItem } from './types'
import type { AimdEditorMessages } from './locales'
import AimdInputToolbar from './AimdInputToolbar.vue'

const props = withDefaults(defineProps<AimdToolbarOptions & {
  showTopBar: boolean
  showMdToolbar: boolean
  showAimdToolbar: boolean
  editorMode: 'source' | 'wysiwyg'
  resolvedMessages: AimdEditorMessages
  localizedFieldTypes: AimdFieldType[]
  localizedMdToolbarItems: MdToolbarItem[]
}>(), {
  toolbarDefaultExpanded: true,
  toolbarExpanded: undefined,
  toolbarPreset: 'full',
})

const emit = defineEmits<{
  (e: 'update:toolbarExpanded', value: boolean): void
  (e: 'switch-mode', mode: 'source' | 'wysiwyg'): void
  (e: 'md-action', action: string, event: MouseEvent): void
  (e: 'open-aimd-dialog', type: string): void
  (e: 'quick-insert-aimd', type: string): void
  (e: 'insert-input', preset: string): void
}>()
// Disclosure only changes controls, never the active editor or its value.
const compactActions = new Set(['bold', 'italic', 'strikethrough', 'ul', 'ol', 'blockquote', 'code', 'link'])
const compact = computed(() => props.toolbarPreset === 'compact')
const markdown = computed(() => !props.showMdToolbar ? [] : compact.value
  ? props.localizedMdToolbarItems.filter(item => compactActions.has(item.action))
  : props.localizedMdToolbarItems)
const fields = computed(() => props.showAimdToolbar && !compact.value && props.localizedFieldTypes.length > 0)
const collapsible = computed(() => props.toolbarCollapsible && (fields.value || markdown.value.length > 0))
const localExpanded = ref(props.toolbarDefaultExpanded)
const expanded = computed(() => !collapsible.value || (props.toolbarExpanded ?? localExpanded.value))
const toggleLabel = computed(() => expanded.value
  ? props.resolvedMessages.mode.collapseToolbar ?? 'Hide formatting tools'
  : props.resolvedMessages.mode.expandToolbar ?? 'Show formatting tools')

function toggleToolbar() {
  const next = !expanded.value
  if (props.toolbarExpanded === undefined) localExpanded.value = next
  emit('update:toolbarExpanded', next)
}
</script>

<template>
  <div class="aimd-editor-toolbar">
    <!-- Mode switch (inside toolbar) -->
    <div v-if="showTopBar" class="aimd-editor-mode-switch">
      <button
        type="button"
        :class="['aimd-editor-mode-btn', { active: editorMode === 'source' }]"
        @click="emit('switch-mode', 'source')"
        :title="resolvedMessages.mode.sourceTitle"
      >
        <span class="aimd-editor-mode-icon" v-html="'<svg xmlns=&quot;http://www.w3.org/2000/svg&quot; width=&quot;14&quot; height=&quot;14&quot; viewBox=&quot;0 0 24 24&quot; fill=&quot;none&quot; stroke=&quot;currentColor&quot; stroke-width=&quot;2&quot; stroke-linecap=&quot;round&quot; stroke-linejoin=&quot;round&quot;><polyline points=&quot;16 18 22 12 16 6&quot;/><polyline points=&quot;8 6 2 12 8 18&quot;/></svg>'" />
        <span>{{ resolvedMessages.mode.source }}</span>
      </button>
      <button
        type="button"
        :class="['aimd-editor-mode-btn', { active: editorMode === 'wysiwyg' }]"
        @click="emit('switch-mode', 'wysiwyg')"
        :title="resolvedMessages.mode.wysiwygTitle"
      >
        <span class="aimd-editor-mode-icon" v-html="'<svg xmlns=&quot;http://www.w3.org/2000/svg&quot; width=&quot;14&quot; height=&quot;14&quot; viewBox=&quot;0 0 24 24&quot; fill=&quot;none&quot; stroke=&quot;currentColor&quot; stroke-width=&quot;2&quot; stroke-linecap=&quot;round&quot; stroke-linejoin=&quot;round&quot;><path d=&quot;M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z&quot;/><circle cx=&quot;12&quot; cy=&quot;12&quot; r=&quot;3&quot;/></svg>'" />
        <span>{{ resolvedMessages.mode.wysiwyg }}</span>
      </button>
    </div>

    <button
      v-if="collapsible"
      type="button"
      class="aimd-editor-toolbar-toggle"
      :class="{ 'with-mode': showTopBar }"
      :aria-expanded="expanded"
      :aria-label="toggleLabel"
      :title="toggleLabel"
      @mousedown.prevent
      @click="toggleToolbar"
    >
      <span aria-hidden="true">Aa</span>
      <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none">
        <path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
    <div v-if="expanded && showTopBar && !collapsible && markdown.length" class="aimd-editor-toolbar-sep" />
    <div v-if="expanded && showTopBar && collapsible" class="aimd-editor-toolbar-break" />

    <!-- Markdown buttons -->
    <template v-if="expanded && markdown.length">
      <template v-for="item in markdown" :key="item.action">
        <div v-if="item.action.startsWith('sep')" class="aimd-editor-toolbar-sep" />
        <button
          v-else
          type="button"
          class="aimd-editor-fmt-btn"
          :title="item.title"
          :aria-label="item.title"
          @mousedown.prevent
          @click="emit('md-action', item.action, $event)"
          v-html="item.svgIcon"
        />
      </template>
    </template>

    <div v-if="expanded && markdown.length && fields" class="aimd-editor-toolbar-divider" />

    <!-- AIMD buttons -->
    <template v-if="expanded && fields">
      <button
        v-for="ft in localizedFieldTypes.filter(field => field.type !== 'var')"
        :key="ft.type"
        type="button"
        class="aimd-editor-fmt-btn aimd-editor-aimd-btn"
        :title="ft.desc"
        :style="{ '--aimd-color': ft.color }"
        @click="emit('open-aimd-dialog', ft.type)"
        @click.middle.prevent="emit('quick-insert-aimd', ft.type)"
      >
        <span class="aimd-editor-aimd-btn-icon" v-html="ft.svgIcon" />
        <span class="aimd-editor-aimd-btn-label">{{ ft.label }}</span>
      </button>
      <AimdInputToolbar v-if="localizedFieldTypes.some(field => field.type === 'var')" :messages="resolvedMessages" @insert="emit('insert-input', $event)" />
    </template>
  </div>
</template>

<style scoped>
.aimd-editor-toolbar-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  gap: 3px;
  padding: 0 7px;
  min-height: 30px;
  border: 1px solid transparent;
  border-radius: 6px;
  font: 600 14px/1.2 system-ui, sans-serif;
  color: #435a75;
  background: transparent;
  cursor: pointer;
}
.aimd-editor-toolbar-toggle.with-mode { margin-inline-start: auto; }
.aimd-editor-toolbar-toggle:hover { background: #e9eff7; }
.aimd-editor-toolbar-toggle:focus-visible { outline: 2px solid #2468c7; outline-offset: 1px; }
.aimd-editor-toolbar-toggle[aria-expanded="true"] { background: #e5efff; color: #1457aa; }
.aimd-editor-toolbar-toggle[aria-expanded="true"] svg { transform: rotate(180deg); }
.aimd-editor-toolbar-break { flex-basis: 100%; height: 0; }
@media (pointer: coarse) {
  .aimd-editor-toolbar-toggle { min-height: 36px; }
  .aimd-editor-toolbar-toggle ~ .aimd-editor-fmt-btn { min-height: 36px; min-width: 32px; }
}
</style>
