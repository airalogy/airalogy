<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import type { Editor } from '@milkdown/kit/core'
import { replaceAll, getMarkdown } from '@milkdown/kit/utils'
import { protectAimdInlineTemplates } from '@airalogy/aimd-core'
import { parseAndExtract } from '@airalogy/aimd-renderer'

import '@milkdown/theme-nord/style.css'
import '@milkdown/kit/prose/tables/style/tables.css'

// Internal
import AimdFieldDialog from './AimdFieldDialog.vue'
import AimdInputFieldDialog from './AimdInputFieldDialog.vue'
import AimdStepFieldDialog from './AimdStepFieldDialog.vue'
import type { AimdInputEditRequest } from './milkdown-aimd-plugin'
import { collectAimdFieldIds, createAimdFieldId } from '../authoring/fields'
import AimdEditorToolbar from './AimdEditorToolbar.vue'
import AimdSourceEditor from './AimdSourceEditor.vue'
import AimdWysiwygEditor from './AimdWysiwygEditor.vue'
import { createAimdEditorMessages } from './locales'
import {
  createAimdFieldTypes,
  createMdToolbarItems,
  getQuickAimdSyntax,
  type AimdEditorProps,
  type AimdEditorImageRequest,
} from './types'
import { useEditorContent } from './useEditorContent'

const props = withDefaults(defineProps<AimdEditorProps>(), {
  modelValue: '',
  messages: () => ({}),
  mode: 'source',
  fieldDisplay: 'detailed',
  theme: 'aimd-light',
  showTopBar: true,
  showToolbar: true,
  showAimdToolbar: true,
  showMdToolbar: true,
  toolbarDefaultExpanded: true,
  toolbarExpanded: undefined,
  imageToolbarAction: 'markdown',
  enableBlockHandle: true,
  enableSlashMenu: true,
  keepInactiveEditorsMounted: true,
  minHeight: 500,
  readonly: false,
  monacoOptions: () => ({}),
})

const emit = defineEmits<{
  (e: 'update:toolbarExpanded', value: boolean): void
  (e: 'update:modelValue', value: string): void
  (e: 'update:mode', mode: 'source' | 'wysiwyg'): void
  (e: 'ready', editor: { monaco?: any; milkdown?: Editor }): void
  (e: 'request-image', request: AimdEditorImageRequest): void
}>()

// --- Resolved messages ---
const resolvedMessages = computed(() => createAimdEditorMessages(props.locale, props.messages))

// --- Composable for content/mode/insertion logic ---
const {
  editorMode,
  content,
  commitUserContent,
  monacoEditor,
  monacoInstance,
  milkdownEditorRef,
  extractedFields,
  toMilkdownMarkdown,
  switchMode,
  syncFromProp,
  insertTextIntoActiveEditor,
  handleMdAction,
  onMilkdownMarkdownUpdated,
  onMilkdownReady: composableOnMilkdownReady,
} = useEditorContent({
  initialContent: props.modelValue,
  initialMode: props.mode,
  resolvedMessages,
  emitModelValue: (val) => emit('update:modelValue', val),
  emitMode: (mode) => emit('update:mode', mode),
})

// Sync external modelValue changes
watch(() => props.modelValue, (val) => syncFromProp(val))

// Sync external mode changes
watch(() => props.mode, (m) => {
  if (m !== editorMode.value) switchMode(m)
})

// --- Theme ---
const currentTheme = ref(props.theme)
function toggleTheme() {
  currentTheme.value = currentTheme.value === 'aimd-light' ? 'aimd-dark' : 'aimd-light'
}

const shouldMountSourceEditor = computed(() => props.keepInactiveEditorsMounted || editorMode.value === 'source')
const shouldMountWysiwygEditor = computed(() => props.keepInactiveEditorsMounted || editorMode.value === 'wysiwyg')

// --- Computed toolbar items ---
const localizedFieldTypes = computed(() => createAimdFieldTypes(resolvedMessages.value))
const localizedMdToolbarItems = computed(() => createMdToolbarItems(resolvedMessages.value))

// --- AIMD Dialog ---
const showAimdDialog = ref(false)
const aimdDialogType = ref('var')
const showInputDialog = ref(false)
const inputPreset = ref('str')
const inputEditRequest = ref<AimdInputEditRequest>()
const showStepDialog = ref(false)
const stepDialogType = ref<'step' | 'check'>('step')
const stepEditRequest = ref<AimdInputEditRequest>()

function editStep(request: AimdInputEditRequest) {
  if (props.readonly) return
  stepDialogType.value = 'step'
  stepEditRequest.value = request
  showStepDialog.value = true
}

function editCheck(request: AimdInputEditRequest) {
  if (props.readonly) return
  stepDialogType.value = 'check'
  stepEditRequest.value = request
  showStepDialog.value = true
}

function saveStep(value: string) {
  if (props.readonly) return
  if (stepEditRequest.value) stepEditRequest.value.apply(value)
  else insertTextIntoActiveEditor(`{{${stepDialogType.value}|${value}}}${stepDialogType.value === 'step' ? '\n\n' : ' '}`)
}

function editInput(request: AimdInputEditRequest) {
  if (props.readonly) return
  inputEditRequest.value = request
  showInputDialog.value = true
}

function saveInput(fieldContent: string) {
  if (props.readonly) return
  if (inputEditRequest.value) inputEditRequest.value.apply(fieldContent)
  else insertTextIntoActiveEditor(`{{var|${fieldContent}}}`)
}

const refSuggestions = computed(() => {
  const fields = extractedFields.value
  if (!fields) return []
  const type = aimdDialogType.value
  if (type === 'ref_step') return fields.step || []
  if (type === 'ref_var') return fields.var || []
  if (type === 'ref_fig') return fields.ref_fig || []
  return []
})

const existingQuizIds = computed(() => {
  const fields = extractedFields.value
  if (!fields?.quiz) return []
  return fields.quiz.map(q => q.id)
})

function openAimdDialog(type: string) {
  if (props.readonly) return
  if (type === 'step' || type === 'check') {
    stepDialogType.value = type
    stepEditRequest.value = undefined
    showStepDialog.value = true
    return
  }
  if (type === 'var') {
    insertInput('str')
    return
  }
  aimdDialogType.value = type
  showAimdDialog.value = true
}

function insertInput(preset: string) {
  if (props.readonly) return
  inputEditRequest.value = undefined
  inputPreset.value = preset
  showInputDialog.value = true
}

function quickInsertAimd(type: string) {
  if (props.readonly) return
  if (type === 'step') {
    insertTextIntoActiveEditor(`{{step|${createAimdFieldId(collectAimdFieldIds(content.value), 'step')}, check=True}}\n\n`)
    return
  }
  if (type === 'var') {
    const id = createAimdFieldId(collectAimdFieldIds(content.value))
    insertTextIntoActiveEditor(`{{var|${id}: str}}`)
    return
  }
  insertTextIntoActiveEditor(getQuickAimdSyntax(type, resolvedMessages.value))
}

function onDialogInsert(syntax: string) {
  insertTextIntoActiveEditor(syntax)
}

function getToolbarButtonRect(target: EventTarget | null): AimdEditorImageRequest['buttonRect'] {
  if (!(target instanceof HTMLElement)) return undefined
  const rect = target.getBoundingClientRect()
  return {
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    left: rect.left,
    width: rect.width,
    height: rect.height,
  }
}

function handleMdToolbarAction(action: string, event: MouseEvent) {
  if (action === 'image' && props.imageToolbarAction === 'custom') {
    emit('request-image', { buttonRect: getToolbarButtonRect(event.currentTarget) })
    return
  }

  handleMdAction(action)
}

// --- Source editor refs ---
const sourceEditorRef = ref<InstanceType<typeof AimdSourceEditor> | null>(null)
const wysiwygEditorRef = ref<InstanceType<typeof AimdWysiwygEditor> | null>(null)

function onSourceContentChange(val: string) {
  commitUserContent(val)
}

function onSourceReady(editor: any) {
  emit('ready', { monaco: editor })
}

function onSourceMonacoLoaded(monaco: any, editor: any) {
  monacoInstance.value = monaco
  monacoEditor.value = editor
}

function onWysiwygReady(editor: Editor) {
  composableOnMilkdownReady(editor)
  emit('ready', { milkdown: editor })
}

// Expose for external access (same public API)
defineExpose({
  getContent: () => content.value,
  setContent: (val: string) => {
    content.value = val
    if (editorMode.value === 'source' && monacoEditor.value) {
      monacoEditor.value.setValue(val)
    } else if (milkdownEditorRef.value) {
      try { milkdownEditorRef.value.action(replaceAll(toMilkdownMarkdown(val))) } catch {}
    }
  },
  getMode: () => editorMode.value,
  setMode: (mode: 'source' | 'wysiwyg') => switchMode(mode),
  getMonacoEditor: () => monacoEditor.value,
  getMilkdownEditor: () => milkdownEditorRef.value,
  insertText: insertTextIntoActiveEditor,
})
</script>

<template>
  <div class="aimd-editor">
    <!-- Unified toolbar: mode switch + markdown + aimd -->
    <AimdEditorToolbar
      v-if="showToolbar"
      :toolbar-collapsible="toolbarCollapsible"
      :toolbar-preset="toolbarPreset"
      :toolbar-default-expanded="toolbarDefaultExpanded"
      :toolbar-expanded="toolbarExpanded"
      @update:toolbar-expanded="emit('update:toolbarExpanded', $event)"
      :show-top-bar="showTopBar"
      :show-md-toolbar="showMdToolbar"
      :show-aimd-toolbar="showAimdToolbar"
      :editor-mode="editorMode"
      :resolved-messages="resolvedMessages"
      :localized-field-types="localizedFieldTypes"
      :localized-md-toolbar-items="localizedMdToolbarItems"
      @switch-mode="switchMode"
      @md-action="handleMdToolbarAction"
      @open-aimd-dialog="openAimdDialog"
      @quick-insert-aimd="quickInsertAimd"
      @insert-input="insertInput"
    />

    <!-- Editor area -->
      <div class="aimd-editor-panel" :style="{ minHeight: minHeight + 'px' }">
        <!-- Source mode: Monaco -->
      <div v-if="shouldMountSourceEditor" v-show="editorMode === 'source'" class="aimd-editor-mode-host">
        <AimdSourceEditor
          ref="sourceEditorRef"
          :content="content"
          :theme="currentTheme"
          :min-height="minHeight"
          :readonly="readonly"
          :monaco-options="monacoOptions"
          :resolved-messages="resolvedMessages"
          @content-change="onSourceContentChange"
          @ready="onSourceReady"
          @monaco-loaded="onSourceMonacoLoaded"
        />
      </div>

      <!-- WYSIWYG mode: Milkdown -->
      <div v-if="shouldMountWysiwygEditor" v-show="editorMode === 'wysiwyg'" class="aimd-editor-mode-host">
        <AimdWysiwygEditor
          :locale="locale"
          ref="wysiwygEditorRef"
          :content="content"
          :min-height="minHeight"
          :enable-block-handle="enableBlockHandle"
          :active="editorMode === 'wysiwyg'"
          :resolved-messages="resolvedMessages"
          :localized-field-types="localizedFieldTypes"
          :field-display="fieldDisplay"
          :edit-input-fields="true"
          :readonly="readonly"
          @markdown-updated="onMilkdownMarkdownUpdated"
          @ready="onWysiwygReady"
          @open-aimd-dialog="openAimdDialog"
          @edit-input="editInput"
          @edit-step="editStep"
          @edit-check="editCheck"
        />
      </div>
    </div>

    <!-- AIMD Field Dialog -->
    <AimdStepFieldDialog v-model:visible="showStepDialog" :field-type="stepDialogType" :content="content" :field-content="stepEditRequest?.content" :messages="resolvedMessages" @save="saveStep" />
    <AimdInputFieldDialog
      v-model:visible="showInputDialog"
      :content="content"
      :field-content="inputEditRequest?.content"
      :initial-preset="inputPreset"
      :var-type-plugins="varTypePlugins"
      :messages="resolvedMessages"
      @save="saveInput"
    />
    <AimdFieldDialog
      :visible="showAimdDialog"
      :initial-type="aimdDialogType"
      :messages="resolvedMessages"
      :ref-suggestions="refSuggestions"
      :var-type-plugins="varTypePlugins"
      :existing-quiz-ids="existingQuizIds"
      @update:visible="showAimdDialog = $event"
      @insert="onDialogInsert"
    />
  </div>
</template>

<style>
.aimd-input-chip {
  display: inline-flex;
  align-items: center;
  min-width: 100px;
  max-width: 100%;
  min-height: 30px;
  padding: 2px 10px;
  margin: 0 3px;
  border: 1px solid #a8bfd8;
  border-radius: 4px;
  background: #f7fafc;
  color: #56697c;
  font: inherit;
  font-size: 14px;
  text-align: left;
  vertical-align: baseline;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.aimd-input-chip:hover { border-color: #1769d2; background: #eef5ff; }
.aimd-input-chip:focus-visible { outline: 2px solid #1769d2; outline-offset: 2px; }
.aimd-input-chip--detailed { font-family: monospace; font-size: 13px; color: #2563eb; }
:is(.aimd-step-chip, .aimd-check-chip) { gap: 6px; flex-wrap: wrap; color: #24292f; }
:is(.aimd-step-chip, .aimd-check-chip) > small { font: 12px/1.4 monospace; color: #667085; }
.aimd-editor {
  display: flex;
  flex-direction: column;
  min-height: 0;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  border: 1px solid #e0e0e0;
  border-radius: 8px;
  overflow: hidden;
}

/* --- Unified toolbar --- */
.aimd-editor-toolbar {
  display: flex;
  align-items: center;
  align-content: flex-start;
  gap: 2px;
  row-gap: 4px;
  padding: 4px 8px;
  background: #fafbfc;
  border-bottom: 1px solid #e0e0e0;
  overflow: visible;
  flex-wrap: wrap;
}

.aimd-editor-mode-switch {
  display: flex;
  background: #eceef1;
  border-radius: 5px;
  padding: 2px;
  gap: 1px;
  flex-shrink: 0;
}

.aimd-editor-mode-btn {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border: none;
  border-radius: 4px;
  background: transparent;
  cursor: pointer;
  font-size: 12px;
  font-weight: 500;
  color: #777;
  transition: all 0.15s;
  white-space: nowrap;
}

.aimd-editor-mode-btn:hover {
  color: #444;
  background: rgba(255,255,255,0.5);
}

.aimd-editor-mode-btn.active {
  background: #fff;
  color: #1a73e8;
  box-shadow: 0 1px 2px rgba(0,0,0,0.08);
}

.aimd-editor-mode-icon {
  display: flex;
  align-items: center;
}

.aimd-editor-toolbar-sep {
  width: 1px;
  height: 20px;
  background: #ddd;
  margin: 0 4px;
  flex-shrink: 0;
}

.aimd-editor-toolbar-divider {
  width: 1px;
  height: 22px;
  background: #ccc;
  margin: 0 6px;
  flex-shrink: 0;
}

.aimd-editor-fmt-btn {
  width: 28px;
  height: 28px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  cursor: pointer;
  color: #555;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.12s;
  padding: 0;
  flex-shrink: 0;
}

.aimd-editor-fmt-btn:hover {
  background: #eceef1;
  color: #222;
}

.aimd-editor-fmt-btn:active {
  background: #dfe1e5;
}

.aimd-editor-fmt-btn svg {
  width: 16px;
  height: 16px;
  display: block;
}

/* AIMD buttons */
.aimd-editor-aimd-btn {
  width: auto;
  gap: 3px;
  padding: 0 7px;
  border: 1px solid color-mix(in srgb, var(--aimd-color, #2563eb) 18%, transparent);
  background: color-mix(in srgb, var(--aimd-color, #2563eb) 4%, transparent);
  border-radius: 4px;
}

.aimd-editor-aimd-btn:hover {
  background: color-mix(in srgb, var(--aimd-color, #2563eb) 12%, transparent);
  border-color: color-mix(in srgb, var(--aimd-color, #2563eb) 35%, transparent);
  color: var(--aimd-color, #2563eb);
}

.aimd-editor-aimd-btn-icon {
  display: flex;
  align-items: center;
}

.aimd-editor-aimd-btn-icon svg {
  width: 13px;
  height: 13px;
}

.aimd-editor-aimd-btn-label {
  font-size: 11px;
  font-weight: 500;
}

/* --- Editor panel --- */
.aimd-editor-panel {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  background: #fff;
  overflow: hidden;
}

.aimd-editor-mode-host {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}

.aimd-editor-source-mode {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
}

.aimd-editor-container {
  flex: 1 1 auto;
  min-height: 0;
  height: auto;
}

.aimd-editor-loading {
  padding: 40px;
  text-align: center;
  color: #888;
}

/* --- WYSIWYG mode (Milkdown) --- */
.aimd-editor-wysiwyg-mode {
  flex: 1 1 auto;
  min-width: 0;
}

.aimd-editor-wysiwyg-mode .milkdown {
  height: 100%;
}

.aimd-editor-wysiwyg-mode .milkdown-editor-content {
  padding: 0 20px 6px;
  min-height: 100%;
  outline: none;
  font-size: 15px;
  line-height: 1.8;
}

.aimd-editor-wysiwyg-mode .milkdown-editor-content .ProseMirror {
  outline: none;
}

.aimd-editor-wysiwyg-mode h1 { font-size: 1.8em; margin: 0.6em 0 0.3em; font-weight: 700; }
.aimd-editor-wysiwyg-mode h2 { font-size: 1.4em; margin: 0.5em 0 0.3em; color: #333; font-weight: 600; border-bottom: 1px solid #eee; padding-bottom: 0.2em; }
.aimd-editor-wysiwyg-mode h3 { font-size: 1.2em; margin: 0.4em 0 0.2em; font-weight: 600; }
.aimd-editor-wysiwyg-mode p { margin: 0.5em 0; }
.aimd-editor-wysiwyg-mode blockquote { border-left: 4px solid #dfe2e5; padding: 8px 16px; margin: 8px 0; color: #666; background: #fafafa; border-radius: 0 4px 4px 0; }
.aimd-editor-wysiwyg-mode ul,
.aimd-editor-wysiwyg-mode ol { padding-left: 24px; margin: 4px 0; }
.aimd-editor-wysiwyg-mode code { background: #f0f2f5; padding: 2px 6px; border-radius: 3px; font-size: 0.9em; font-family: 'SF Mono', 'Fira Code', monospace; }
.aimd-editor-wysiwyg-mode pre { background: #1e1e2e; color: #cdd6f4; padding: 16px; border-radius: 8px; overflow-x: auto; }
.aimd-editor-wysiwyg-mode pre code { background: none; padding: 0; color: inherit; }
.aimd-editor-wysiwyg-mode hr { border: none; border-top: 2px solid #e8e8e8; margin: 16px 0; }
.aimd-editor-wysiwyg-mode img { max-width: 100%; border-radius: 4px; }
.aimd-editor-wysiwyg-mode a { color: #1a73e8; text-decoration: none; }
.aimd-editor-wysiwyg-mode a:hover { text-decoration: underline; }
.aimd-editor-wysiwyg-mode li { margin: 2px 0; }
.aimd-editor-wysiwyg-mode .tableWrapper { overflow-x: auto; margin: 12px 0; }

.aimd-diagram-editor {
  --diagram-header: 2.75rem;
  position: relative;
  min-width: 0;
  margin-block: 1em;
  border: 1px solid #dce6f3;
  border-radius: 10px;
  background: linear-gradient(#f7f9fc 0 var(--diagram-header), #fff var(--diagram-header));
  container-type: inline-size;
}
.aimd-diagram-caption,
.aimd-diagram-source > summary {
  display: flex;
  align-items: center;
  gap: .4rem;
  min-height: var(--diagram-header);
  color: #475b74;
  font: 500 .875rem/1.5 system-ui, sans-serif;
  user-select: none;
}
.aimd-diagram-caption {
  position: absolute;
  inset-inline-start: .85rem;
  pointer-events: none;
}
.aimd-diagram-source > summary {
  margin-inline-start: auto;
  width: fit-content;
  padding-inline: .85rem;
  cursor: pointer;
  list-style: none;
  color: #225ea8;
  border-radius: 8px;
}
.aimd-diagram-source > summary::-webkit-details-marker { display: none; }
.aimd-diagram-source > summary::before {
  content: '';
  width: 1rem;
  height: 1rem;
  background: currentColor;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linejoin='round'%3E%3Cpath d='m4 16 12-12a3 3 0 0 1 4 4L8 20l-5 1Z M14 6l4 4'/%3E%3C/svg%3E") center/contain no-repeat;
}
.aimd-diagram-source[open] > summary::before {
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2'%3E%3Cpath d='m5 15 7-7 7 7'/%3E%3C/svg%3E");
}
.aimd-diagram-source > summary:hover,
.aimd-diagram-source > summary:focus-visible { background: #e8f1fe; color: #1356bf; }
.aimd-diagram-editor .aimd-diagram-source > pre {
  margin: 0;
  max-height: clamp(9rem, 32vh, 18rem);
  border-radius: 0;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: .875rem/1.6 monospace;
}
.aimd-diagram-editor .aimd-mermaid { margin: 0; }
.aimd-diagram-editor .aimd-mermaid__viewport { border: 0; border-radius: 0; }
.aimd-diagram-preview { border-top: 1px solid #dce6f3; min-width: 0; padding: .5rem; }
@container (min-width: 50rem) {
  .aimd-diagram-editor .aimd-diagram-source[open] > pre {
    position: absolute;
    inset-block: var(--diagram-header) 0;
    inset-inline-start: 0;
    width: 42%;
    box-sizing: border-box;
    border-end-start-radius: 9px;
    max-height: none;
  }
  .aimd-diagram-source[open] + .aimd-diagram-preview {
    margin-inline-start: 42%;
    min-height: 15rem;
  }
}
@container (max-width: 14rem) {
  .aimd-diagram-caption { display: none; }
}
@media print {
  .aimd-diagram-editor { border: 0; background: none; }
  .aimd-diagram-source, .aimd-diagram-caption { display: none; }
  .aimd-diagram-editor .aimd-diagram-preview { margin: 0; border: 0; }
}

/* Block handle (BlockProvider - follows cursor line) */
.aimd-block-handle {
  position: absolute;
  z-index: 10;
  transition: top 0.15s ease, left 0.15s ease;
}
.aimd-block-handle[data-show="false"] {
  opacity: 0;
  pointer-events: none;
  top: 0 !important;
  left: 0 !important;
}
.aimd-block-handle-btn {
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  background: #fff;
  border: 1px solid #e0e0e0;
  color: #aaa;
  cursor: pointer;
  transition: all 0.15s;
  box-shadow: 0 1px 2px rgba(0,0,0,0.05);
}
.aimd-block-handle-btn:hover {
  background: #f0f2f5;
  border-color: #c0c0c0;
  color: #555;
}

/* Block add menu popup */
.aimd-block-add-menu {
  position: fixed;
  z-index: 10000;
  background: #fff;
  border: 1px solid #e0e0e0;
  border-radius: 8px;
  box-shadow: 0 4px 16px rgba(0,0,0,0.12);
  padding: 4px;
  min-width: 200px;
  max-height: 400px;
  overflow-y: auto;
}
.aimd-block-add-menu-group-label {
  padding: 6px 12px 2px;
  font-size: 11px;
  font-weight: 600;
  color: #999;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}
.aimd-block-add-menu-divider {
  height: 1px;
  background: #eee;
  margin: 4px 8px;
}
.aimd-block-add-menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 12px;
  border: none;
  background: none;
  border-radius: 5px;
  cursor: pointer;
  font-size: 13px;
  color: #333;
  text-align: left;
  transition: background 0.1s;
}
.aimd-block-add-menu-item:hover {
  background: #f0f2f5;
}
.aimd-block-add-menu-icon {
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  background: #f0f2f5;
  color: #666;
  flex-shrink: 0;
}

.aimd-block-add-menu-icon svg {
  width: 14px;
  height: 14px;
}

/* ── Table block component (official milkdown style) ── */
.milkdown-table-block {
  display: block;
  margin: 4px 0;
}
.milkdown-table-block table {
  margin: 0 !important;
  border-radius: 0 !important;
}
.milkdown-table-block .handle {
  position: absolute;
  z-index: 50;
  cursor: grab;
  font-size: 14px;
}
.milkdown-table-block .cell-handle {
  left: -999px;
  top: -999px;
  z-index: 100;
  height: 24px;
  transition: opacity 0.2s ease 0.2s;
  background-color: #a8d4ff;
  padding: 0 8px;
  border-radius: 8px;
  position: absolute;
}
.milkdown-table-block .cell-handle[data-role="col-drag-handle"] {
  transform: translateY(50%);
}
.milkdown-table-block .cell-handle[data-role="row-drag-handle"] {
  transform: translateX(50%);
}
.milkdown-table-block .cell-handle[data-show="false"] {
  opacity: 0;
}
.milkdown-table-block .line-handle[data-show="false"] {
  opacity: 0;
}
.milkdown-table-block .handle:hover {
  opacity: 1;
}
.milkdown-table-block .cell-handle .button-group {
  position: absolute;
  height: 30px;
  top: -32px;
  display: flex;
  transform: translateX(-50%);
  left: 50%;
  background-color: #fff;
  border: 1px solid #ccc;
  border-radius: 4px;
}
.milkdown-table-block .cell-handle .button-group[data-show="false"] {
  display: none;
}
.milkdown-table-block .cell-handle .button-group button {
  padding-left: 8px;
  padding-right: 8px;
  width: max-content;
  border: none;
  background: none;
  cursor: pointer;
}
.milkdown-table-block .cell-handle .button-group button:hover {
  background-color: #f0f0f0;
}
.milkdown-table-block .line-handle {
  background-color: #a8d4ff;
  transition: opacity 0.2s ease-in-out;
}
.milkdown-table-block .line-handle[data-role="x-line-drag-handle"] {
  height: 2px;
}
.milkdown-table-block .line-handle[data-role="y-line-drag-handle"] {
  width: 2px;
}
.milkdown-table-block .line-handle .add-button {
  color: #1a73e8;
  border: 1px solid #a8d4ff;
  padding: 0 4px;
  border-radius: 8px;
  width: max-content;
  background: #fff;
  cursor: pointer;
}
.milkdown-table-block .line-handle[data-role="x-line-drag-handle"] .add-button {
  position: absolute;
  transform: translateX(-100%);
  top: -12px;
  height: 24px;
}
.milkdown-table-block .line-handle[data-role="y-line-drag-handle"] .add-button {
  position: absolute;
  transform: translateX(-50%);
  top: -24px;
  height: 24px;
}
.milkdown-table-block .line-handle[data-display-type="indicator"] .add-button {
  display: none;
}
.milkdown-table-block .drag-preview {
  position: absolute;
  z-index: 100;
  border: 1px solid #ccc;
  opacity: 0.5;
  display: flex;
  flex-direction: column;
}
.milkdown-table-block .drag-preview table {
  margin: 0;
}
.milkdown-table-block .drag-preview[data-show="false"] {
  display: none;
}

/* Table cell styles */
.aimd-editor-wysiwyg-mode th,
.aimd-editor-wysiwyg-mode td {
  border: 1px solid #ddd;
  padding: 4px 16px;
  position: relative;
}
.aimd-editor-wysiwyg-mode th {
  background: #f5f7fa;
  font-weight: 600;
}
/* Remove browser default blue outline, add custom selection border */
.aimd-editor-wysiwyg-mode .ProseMirror-selectednode {
  outline: none !important;
}
.milkdown-table-block .ProseMirror-selectednode {
  outline: none !important;
  background-color: transparent !important;
}
/* Table cell click selection border */
.aimd-editor-wysiwyg-mode td:has(.ProseMirror-selectednode),
.aimd-editor-wysiwyg-mode th:has(.ProseMirror-selectednode) {
  outline: 1px solid #a8a8a8;
  outline-offset: -1px;
}
.aimd-editor-wysiwyg-mode .selectedCell {
  position: relative;
}
.aimd-editor-wysiwyg-mode .selectedCell::after {
  content: '';
  position: absolute;
  inset: 0;
  background-color: #d5d5d5;
  opacity: 0.4;
  pointer-events: none;
}
.aimd-editor-wysiwyg-mode .selectedCell::selection {
  background: transparent;
}

/* Table button icon sizing */
.milkdown-table-block .cell-handle .button-group button svg {
  width: 18px;
  height: 18px;
  fill: currentColor;
}
.milkdown-table-block .cell-handle svg {
  width: 14px;
  height: 14px;
  fill: currentColor;
}
.milkdown-table-block .line-handle .add-button svg {
  width: 16px;
  height: 16px;
  fill: currentColor;
}

/* Placeholder for empty paragraphs */
.aimd-placeholder {
  position: relative;
}
.aimd-placeholder::before {
  content: attr(data-placeholder);
  position: absolute;
  color: #aaa;
  pointer-events: none;
  font-style: italic;
}

/* AIMD inline field chip styles (fallback) */
.aimd-editor-wysiwyg-mode aimd-field {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 8px 1px 6px;
  border-radius: 4px;
  font-size: 13px;
  font-family: 'SF Mono', 'Fira Code', Consolas, monospace;
  line-height: 1.6;
  vertical-align: baseline;
  border: 1px solid rgba(37, 99, 235, 0.2);
  background: rgba(37, 99, 235, 0.05);
  color: #2563eb;
}
</style>
