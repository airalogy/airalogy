import { h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import AimdVarField from '../components/AimdVarField.vue'
import AimdRecorder from '../components/AimdRecorder.vue'
import { fieldDisplayKey } from '../composables/useFieldPresentation'
import { createAimdRecorderMessages } from '../locales'
import type { AimdProtocolRecordData } from '../types'

describe('compact field presentation', () => {
  it('places one optional hint before an editable compact input, including after clearing it or switching modes', async () => {
    const wrapper = mount(AimdRecorder, { props: {
      content: '{{var|sample: str}} {{var|day: date}} {{var|ratio: float | None = None}}',
      locale: 'zh-CN', fieldDisplay: 'compact', showSearch: false,
    } })
    await flushPromises()
    const ratio = wrapper.get('[data-rec-focus-key="var:ratio"]')
    const row = wrapper.get('.aimd-rec-inline__control-row')
    expect(row.get('[data-rec-focus-key="var:ratio"]').element).toBe(ratio.element)
    await ratio.setValue('1')
    const updates = wrapper.emitted<[AimdProtocolRecordData]>('update:modelValue') ?? []
    const edited = updates[updates.length - 1]?.[0]
    expect(edited).toMatchObject({ var: { ratio: 1 } })
    const marker = row.get('.aimd-field__optional-marker')
    expect(marker.text()).toBe('选填')
    expect(marker.element).toBe(row.element.firstElementChild)
    expect(marker.element.nextElementSibling?.contains(ratio.element)).toBe(true)
    await wrapper.setProps({ fieldDisplay: 'detailed', modelValue: edited })
    await flushPromises()
    expect(wrapper.get('.aimd-field__label .aimd-field__optional-marker').text()).toBe('选填')
    await wrapper.setProps({ fieldDisplay: 'compact' })
    await flushPromises()
    const restored = wrapper.get<HTMLInputElement>('[data-rec-focus-key="var:ratio"]')
    expect(restored.element.value).toBe('1')
    await restored.setValue('')
    expect(wrapper.findAll('.aimd-field__optional-marker')).toHaveLength(1)
    expect(wrapper.find('.aimd-rec-inline__compact-actions').exists()).toBe(false)
    wrapper.unmount()
  })

  it('renders a standalone step heading once and preserves the following instructions', async () => {
    const wrapper = mount(AimdRecorder, { props: {
      content: '## {{step|register_run, title="登记本次测试", check=True}}\n\n填写操作人。',
      locale: 'zh-CN', fieldDisplay: 'compact', showSearch: false,
    } })
    await flushPromises()
    const step = wrapper.get('h2 .aimd-rec-inline--step')
    expect(step.text().match(/登记本次测试/g)).toHaveLength(1)
    expect(step.text()).not.toContain('register_run')
    expect(step.find('input[type="checkbox"]').exists()).toBe(true)
    expect(wrapper.get('p').text()).toBe('填写操作人。')
    wrapper.unmount()
  })

  it('keeps the optional photo hint in the upload control or selected file identity', async () => {
    const wrapper = mount(AimdRecorder, { props: {
      content: [
        '{{var|operator: str}}',
        '{{var|count: int}}',
        '{{var|photo: FileIdJPG | None = None, title="异常现场照片"}}',
      ].join('\n\n'),
      locale: 'zh-CN', fieldDisplay: 'compact', showSearch: false,
    } })
    await flushPromises()
    const marker = '.aimd-field__optional-marker'
    const trigger = wrapper.get('.aimd-rec-file-field__trigger')
    expect(trigger.get(marker).text()).toBe('选填')
    expect(trigger.find('input[type="file"]').exists()).toBe(true)
    expect(wrapper.findAll(marker)).toHaveLength(1)
    await wrapper.setProps({ modelValue: { var: { photo: 'airalogy.id.file.demo.jpg' } } })
    await flushPromises()
    expect(wrapper.get('.aimd-rec-file-card__identity').get(marker).text()).toBe('选填')
    expect(wrapper.findAll(marker)).toHaveLength(1)
    wrapper.unmount()
  })

  it('retains list controls, assigner actions and errors while hiding technical metadata', async () => {
    const wrapper = mount(AimdVarField, {
      props: {
        node: { type: 'aimd', fieldType: 'var', scope: 'var', id: 'field_1', raw: '{{var|field_1: list[str]}}', definition: { id: 'field_1', type: 'list[str]', kwargs: { title: 'Samples' } } },
        disabled: false, extraClasses: [], messages: createAimdRecorderMessages('en-US'),
        displayValue: '', value: ['A'] as any, inputKind: 'scalar-list', initialized: true,
        assignerControl: h('button', { class: 'test-calculate' }, 'Calculate'),
        assignerError: 'Connection unavailable',
      },
      global: { provide: { [fieldDisplayKey as symbol]: ref('compact') } },
    })
    expect(wrapper.find('.aimd-field__label').exists()).toBe(false)
    expect(wrapper.get('.test-calculate').text()).toBe('Calculate')
    expect(wrapper.text()).toContain('Connection unavailable')
    expect(wrapper.text()).toContain('JSON')
    const input = wrapper.get('.aimd-rec-scalar-list__input')
    await input.setValue('B')
    await flushPromises()
    const changes = wrapper.emitted('change') ?? []
    expect(changes[changes.length - 1]?.[0]).toMatchObject({ id: 'field_1', value: ['B'] })
    wrapper.unmount()
  })
})
