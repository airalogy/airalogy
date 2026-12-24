import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { expect, it, vi } from 'vitest'
import { AimdMarkdownPreview } from '../vue/markdown-preview'
import { AimdMermaidDiagram } from '../vue/mermaid-diagram'

const code = 'gantt\n    title 中文排期\n    首轮 :a, 2026-12-25, 3d'
const content = '```mermaid\n' + code + '\n```\n\n```python\nprint("你好")\n```'

it.each(['md', 'aimd', 'report'] as const)('shares the same diagram in %s and respects host overrides', async (mode) => {
  const wrapper = mount(AimdMarkdownPreview, {
    props: {
      content, format: mode === 'md' ? 'md' : 'aimd',
      renderOptions: { locale: 'zh-CN' },
      readonlyRecordData: mode === 'report' ? { data: { var: { reading: 42 } } } : undefined,
    },
  })
  await vi.waitFor(() => expect(wrapper.findAllComponents(AimdMermaidDiagram)).toHaveLength(1))
  expect(wrapper.getComponent(AimdMermaidDiagram).props('code').trim()).toBe(code)
  expect(wrapper.text()).toContain('print("你好")')
  await wrapper.setProps({ mermaidComponent: defineComponent({
    props: ['code'], setup: props => () => h('span', { class: 'custom' }, props.code),
  }) })
  await vi.waitFor(() => expect(wrapper.get('.custom').text()).toContain('中文排期'))
  expect(wrapper.findComponent(AimdMermaidDiagram).exists()).toBe(false)
  wrapper.unmount()
})
