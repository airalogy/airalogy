import { expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import AimdWysiwygEditor from '../vue/AimdWysiwygEditor.vue'
import { createAimdEditorMessages } from '../vue/locales'

it('never mounts a handle when reading and removes it when editing ends', async () => {
  const wrapper = mount(AimdWysiwygEditor, {
    attachTo: document.body,
    props: {
      content: '## Notes\n\nA paragraph.',
      minHeight: 100,
      enableBlockHandle: true,
      readonly: true,
      locale: 'en-US',
      resolvedMessages: createAimdEditorMessages('en-US'),
      localizedFieldTypes: [],
    },
  })
  try {
    await vi.waitFor(() => expect(wrapper.emitted('ready')).toHaveLength(1))
    expect(wrapper.find('.aimd-block-handle').exists()).toBe(false)
    await wrapper.setProps({ readonly: false })
    await vi.waitFor(() => expect(wrapper.findAll('.aimd-block-handle')).toHaveLength(1))
    await wrapper.setProps({ readonly: true })
    await vi.waitFor(() => expect(wrapper.find('.aimd-block-handle').exists()).toBe(false))
    expect(wrapper.emitted('ready')).toHaveLength(1)
    expect(wrapper.text()).toContain('A paragraph.')
  } finally {
    wrapper.unmount()
  }
})
