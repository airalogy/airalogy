import { Editor, defaultValueCtx, editorViewCtx, rootCtx } from '@milkdown/kit/core'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { TextSelection } from '@milkdown/kit/prose/state'
import { getMarkdown } from '@milkdown/kit/utils'
import { useEditorContent } from '../vue/useEditorContent'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import AimdEditorToolbar from '../vue/AimdEditorToolbar.vue'
import { createAimdEditorMessages } from '../vue/locales'
import { createAimdFieldTypes, createMdToolbarItems } from '../vue/types'

const messages = createAimdEditorMessages('zh-CN')
const defaults = {
  showTopBar: true,
  showMdToolbar: true,
  showAimdToolbar: true,
  editorMode: 'wysiwyg' as const,
  resolvedMessages: messages,
  localizedMdToolbarItems: createMdToolbarItems(messages),
  localizedFieldTypes: createAimdFieldTypes(messages),
}
const toggle = '.aimd-editor-toolbar-toggle'
const tools = '.aimd-editor-fmt-btn'

describe('formatting disclosure', () => {
  it('keeps the existing full toolbar unless configured', () => {
    const wrapper = mount(AimdEditorToolbar, { props: { ...defaults, toolbarDefaultExpanded: false } })
    expect(wrapper.find(toggle).exists()).toBe(false)
    expect(wrapper.find('.aimd-editor-aimd-btn').exists()).toBe(true)
    expect(wrapper.findAll(tools).length).toBeGreaterThan(10)
    wrapper.unmount()
  })

  it('preserves mode, selection on pointer down, and command events with a compact toolbar', async () => {
    const wrapper = mount(AimdEditorToolbar, { props: {
      ...defaults, toolbarCollapsible: true, toolbarDefaultExpanded: false, toolbarPreset: 'compact',
    } })
    const button = wrapper.get(toggle)
    expect(button.attributes('aria-expanded')).toBe('false')
    expect(button.attributes('aria-label')).toBe('展开格式工具')
    expect(wrapper.findAll(tools)).toHaveLength(0)
    expect(wrapper.findAll('.aimd-editor-mode-btn')).toHaveLength(2)
    const down = new MouseEvent('mousedown', { cancelable: true })
    button.element.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    await button.trigger('click')
    expect(button.attributes('aria-expanded')).toBe('true')
    expect(button.attributes('aria-label')).toBe('收起格式工具')
    expect(wrapper.findAll(tools)).toHaveLength(8)
    expect(wrapper.find('.aimd-input-tools').exists()).toBe(false)
    await wrapper.get(tools).trigger('click')
    expect(wrapper.emitted('md-action')?.[0][0]).toBe('bold')
    await wrapper.setProps({ editorMode: 'source' })
    expect(wrapper.findAll(tools)).toHaveLength(8)
    await button.trigger('click')
    expect(wrapper.emitted('update:toolbarExpanded')).toEqual([[true], [false]])
    expect(wrapper.emitted('switch-mode')).toBeUndefined()
    wrapper.unmount()
  })

  it('honors controlled updates, localized copy and section flags', async () => {
    const wrapper = mount(AimdEditorToolbar, { props: {
      ...defaults, toolbarCollapsible: true, toolbarExpanded: false, showTopBar: false,
      resolvedMessages: createAimdEditorMessages('en-US'),
    } })
    expect(wrapper.get(toggle).attributes('title')).toBe('Show formatting tools')
    await wrapper.get(toggle).trigger('click')
    expect(wrapper.emitted('update:toolbarExpanded')).toEqual([[true]])
    expect(wrapper.find(tools).exists()).toBe(false)
    await wrapper.setProps({ toolbarExpanded: true, showMdToolbar: false })
    expect(wrapper.find('.aimd-input-tools').exists()).toBe(true)
    await wrapper.setProps({ showAimdToolbar: false })
    expect(wrapper.find(toggle).exists()).toBe(false)
    wrapper.unmount()
  })
})

it('formats selected visual text in place without overwriting it with a snippet', async () => {
  const root = document.createElement('div')
  document.body.appendChild(root)
  const text = 'Testing toolbar'
  const editor = await Editor.make().config(ctx => {
    ctx.set(rootCtx, root)
    ctx.set(defaultValueCtx, text)
  }).use(commonmark).use(gfm).create()
  try {
    const content = useEditorContent({
      initialMode: 'wysiwyg', initialContent: text, resolvedMessages: { value: messages },
      emitMode: () => {}, emitModelValue: () => {},
    })
    content.onMilkdownReady(editor)
    editor.action(ctx => {
      const view = ctx.get(editorViewCtx)
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 8)))
    })
    content.handleMdAction('bold')
    expect(editor.action(getMarkdown()).trim()).toBe('**Testing** toolbar')
    content.handleMdAction('bold')
    expect(editor.action(getMarkdown()).trim()).toBe(text)
    content.handleMdAction('ul')
    expect(editor.action(getMarkdown()).trim()).toMatch(/^[-*+] Testing toolbar$/)
  } finally {
    await editor.destroy()
    root.remove()
  }
})
