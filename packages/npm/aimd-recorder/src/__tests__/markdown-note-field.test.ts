import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { describe, expect, it, vi } from 'vitest'

const { createCodeBlockRendererMock, loadShikiHighlighterMock, renderToVueMock } = vi.hoisted(() => ({
  createCodeBlockRendererMock: vi.fn(() => vi.fn()),
  loadShikiHighlighterMock: vi.fn(() => new Promise(() => {})),
  renderToVueMock: vi.fn(),
}))

vi.mock('@airalogy/aimd-editor/vue', () => ({
  AimdEditor: defineComponent({
    name: 'AimdEditorMock',
    props: {
      modelValue: {
        type: String,
        default: '',
      },
    },
    emits: ['update:modelValue'],
    setup(props, { emit }) {
      return () => h('textarea', {
        class: 'aimd-editor-mock',
        value: props.modelValue,
        onInput: (event: Event) => emit('update:modelValue', (event.target as HTMLTextAreaElement).value),
      })
    },
  }),
}))

vi.mock('@airalogy/aimd-renderer', () => ({
  createCodeBlockRenderer: createCodeBlockRendererMock,
  createMermaidRenderer: () => () => null,
  loadShikiHighlighter: loadShikiHighlighterMock,
  renderToVue: renderToVueMock,
}))

import AimdMarkdownNoteField from '../components/AimdMarkdownNoteField.vue'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const source = readFileSync(resolve(__dirname, '../components/AimdMarkdownNoteField.vue'), 'utf8')

async function flushUi() {
  await Promise.resolve()
  await new Promise(resolve => setTimeout(resolve, 0))
  await nextTick()
}

describe('AimdMarkdownNoteField', () => {
  it('uses the shared compact Monaco editor height behavior', () => {
    expect(source).toContain('createMonacoAutoHeight')
    expect(source).toContain('--aimd-markdown-note-editor-height')
    expect(source).toMatch(/const noteEditorHeight = noteAutoHeight\.editorHeight/)
    expect(source).toMatch(/noteAutoHeight\.attachEditor\(editor\.monaco\)/)
    expect(source).toMatch(/:min-height="noteEditorHeight"/)
    expect(source).not.toContain('minHeight: 220')
  })

  it('offers an explicit preview/source switch for note markdown', () => {
    expect(source).toContain('aimd-markdown-note-field__view-switch')
    expect(source).toContain('aimd-markdown-note-field__view-btn--preview')
    expect(source).toContain('aimd-markdown-note-field__view-btn--source')
    expect(source).toContain('switchToPreview')
    expect(source).toContain('guardModeSwitchFocus')
  })

  it('renders saved notes as compact markdown preview by default', async () => {
    renderToVueMock.mockImplementation(async (content: string) => ({
      nodes: [h('div', { class: 'aimd-rendered-note' }, `rendered:${content}`)],
      fields: {},
    }))

    const wrapper = mount(AimdMarkdownNoteField, {
      props: {
        modelValue: '**keep cold**',
        locale: 'en-US',
      },
    })

    await flushUi()

    expect(renderToVueMock).toHaveBeenCalledWith('**keep cold**', expect.objectContaining({
      locale: 'en-US',
      elementRenderers: { pre: expect.any(Function) },
    }))
    expect(wrapper.find('.aimd-markdown-note-field__preview').exists()).toBe(true)
    expect(wrapper.find('.aimd-markdown-note-field__preview').classes()).toContain('aimd-renderer')
    expect(wrapper.find('.aimd-rendered-note').text()).toContain('rendered:**keep cold**')
    expect(wrapper.find('.aimd-editor-mock').exists()).toBe(false)
  })

  it('switches to editor mode only when the user asks to edit', async () => {
    renderToVueMock.mockImplementation(async (content: string) => ({
      nodes: [h('div', { class: 'aimd-rendered-note' }, `rendered:${content}`)],
      fields: {},
    }))

    const wrapper = mount(AimdMarkdownNoteField, {
      props: {
        modelValue: '- add buffer',
        locale: 'en-US',
      },
    })

    await flushUi()
    await wrapper.find('.aimd-markdown-note-field__view-btn--source').trigger('click')
    await nextTick()

    expect(wrapper.find('.aimd-editor-mock').exists()).toBe(true)
    expect(wrapper.find('.aimd-markdown-note-field__preview').exists()).toBe(false)
  })

  it('keeps source mode open when the preview/source toggle briefly loses focus', async () => {
    renderToVueMock.mockImplementation(async (content: string) => ({
      nodes: [h('div', { class: 'aimd-rendered-note' }, `rendered:${content}`)],
      fields: {},
    }))

    const wrapper = mount(AimdMarkdownNoteField, {
      props: {
        modelValue: 'Existing **note**',
        locale: 'en-US',
      },
      attachTo: document.body,
    })

    await flushUi()
    await wrapper.find('.aimd-markdown-note-field__view-btn--source').trigger('click')
    await wrapper.trigger('focusout', { relatedTarget: null })
    await flushUi()

    expect(wrapper.find('.aimd-editor-mock').exists()).toBe(true)
    expect(wrapper.find('.aimd-markdown-note-field__preview').exists()).toBe(false)
    expect(wrapper.emitted('blur')).toBeFalsy()

    wrapper.unmount()
  })

  it('opens empty notes directly in editor mode', () => {
    const wrapper = mount(AimdMarkdownNoteField, {
      props: {
        modelValue: '',
        locale: 'en-US',
      },
    })

    expect(wrapper.find('.aimd-editor-mock').exists()).toBe(true)
    expect(wrapper.find('.aimd-markdown-note-field__preview').exists()).toBe(false)
  })

  it('returns to preview mode after blur when the note has content', async () => {
    renderToVueMock.mockImplementation(async (content: string) => ({
      nodes: [h('div', { class: 'aimd-rendered-note' }, `rendered:${content}`)],
      fields: {},
    }))

    const wrapper = mount(AimdMarkdownNoteField, {
      props: {
        modelValue: '',
        locale: 'en-US',
      },
      attachTo: document.body,
    })

    await wrapper.find('.aimd-editor-mock').setValue('Use **fresh** tip')
    await wrapper.trigger('focusout', { relatedTarget: document.body })
    await flushUi()

    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['Use **fresh** tip'])
    expect(wrapper.emitted('blur')).toBeTruthy()
    expect(wrapper.find('.aimd-markdown-note-field__preview').exists()).toBe(true)
    expect(wrapper.find('.aimd-editor-mock').exists()).toBe(false)

    wrapper.unmount()
  })

  it('switches edited notes into rendered preview on demand', async () => {
    renderToVueMock.mockImplementation(async (content: string) => ({
      nodes: [h('div', { class: 'aimd-rendered-note' }, `rendered:${content}`)],
      fields: {},
    }))

    const wrapper = mount(AimdMarkdownNoteField, {
      props: {
        modelValue: '',
        locale: 'en-US',
      },
    })

    await wrapper.find('.aimd-editor-mock').setValue('Preview **this** note')
    await nextTick()
    await wrapper.find('.aimd-markdown-note-field__view-btn--preview').trigger('click')
    await flushUi()

    expect(renderToVueMock).toHaveBeenCalledWith('Preview **this** note', expect.objectContaining({
      locale: 'en-US',
    }))
    expect(wrapper.find('.aimd-markdown-note-field__preview').exists()).toBe(true)
    expect(wrapper.find('.aimd-rendered-note').text()).toContain('rendered:Preview **this** note')
    expect(wrapper.find('.aimd-editor-mock').exists()).toBe(false)
  })

  it('offers an explicit close action while editing notes', async () => {
    const wrapper = mount(AimdMarkdownNoteField, {
      props: {
        modelValue: '',
        locale: 'en-US',
      },
    })

    await wrapper.find('.aimd-markdown-note-field__editor-close').trigger('click')

    expect(wrapper.emitted('close')).toBeTruthy()
    expect(wrapper.emitted('blur')).toBeTruthy()
  })
})
