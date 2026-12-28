import { afterEach, expect, it } from 'vitest'
import { Editor, defaultValueCtx, editorViewCtx, rootCtx } from '@milkdown/kit/core'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { DOMParser, DOMSerializer } from '@milkdown/kit/prose/model'
import { getMarkdown, replaceAll } from '@milkdown/kit/utils'
import { aimdMilkdownPlugins } from '../vue/milkdown-aimd-plugin'
import { mermaidViewPlugin, updatedCodeViews } from '../vue/mermaid-code-view'
import { codeBlockMetadataSchema } from '../vue/milkdown-code-block-metadata'

const editors: Editor[] = []
afterEach(async () => {
  for (const editor of editors.splice(0)) await editor.destroy()
  document.body.replaceChildren()
})

it.each([
  ['assigner runtime=client', 'runtime=client'],
  ['python title="original.py" linenos', 'title="original.py" linenos'],
  ['fig', ''],
  ['', ''],
])('preserves fence information %s through visual edits and DOM copies', async (info, meta) => {
  const original = `\`\`\`${info}\nvalue = 1\n\`\`\``
  const root = document.createElement('div')
  document.body.append(root)
  const editor = await Editor.make().config(ctx => {
    ctx.set(rootCtx, root)
    ctx.set(defaultValueCtx, original)
  }).use(commonmark).use(codeBlockMetadataSchema).create()
  editors.push(editor)
  for (let i = 0; i < 3; i++) {
    expect(editor.action(getMarkdown()).trim()).toBe(original)
    editor.action(replaceAll(editor.action(getMarkdown())))
  }
  editor.action(ctx => {
    const view = ctx.get(editorViewCtx)
    const holder = document.createElement('div')
    holder.append(DOMSerializer.fromSchema(view.state.schema).serializeFragment(view.state.doc.content))
    const copied = DOMParser.fromSchema(view.state.schema).parse(holder)
    expect(copied.firstChild?.attrs.meta).toBe(meta)
    expect(copied.firstChild?.textContent).toBe('value = 1')
  })
})

it('preserves diagram code and metadata through edits without serializing the preview', async () => {
  const original = '{{var|observation: str}}\n\n```mermaid title="评审"\ngantt\n    title 初稿\n```\n\n```python\nprint(1)\n```'
  const root = document.createElement('div')
  document.body.append(root)
  const editor = await Editor.make().config(ctx => {
    ctx.set(rootCtx, root)
    ctx.set(defaultValueCtx, original)
  }).use(commonmark).use(codeBlockMetadataSchema)
    .use(mermaidViewPlugin(false, 'zh-CN')).use(aimdMilkdownPlugins).create()
  editors.push(editor)
  expect(root.querySelector('.aimd-field-chip')?.textContent).toContain('observation')
  expect(root.querySelectorAll('.aimd-mermaid')).toHaveLength(1)
  const source = root.querySelector<HTMLDetailsElement>('details.aimd-diagram-source')!
  expect(source.parentElement?.querySelector('.aimd-diagram-caption')?.textContent).toBe('甘特图')
  expect(source.nextElementSibling?.querySelector('.aimd-mermaid')).toBeTruthy()
  expect(source.open).toBe(false)
  expect(source.querySelector('summary')?.textContent).toBe('编辑图表')
  source.querySelector('summary')!.click()
  expect(source.open).toBe(true)
  source.dispatchEvent(new Event('toggle'))
  expect(source.querySelector('summary')?.textContent).toBe('收起源码')
  expect(source.querySelector('code')?.textContent).toContain('初稿')
  source.querySelector('summary')!.click()
  expect(source.open).toBe(false)
  expect(root.querySelector('pre[data-language="python"]')?.textContent).toBe('print(1)')
  expect(editor.action(getMarkdown()).trim()).toBe(original)
  const next = original.replace('初稿', '修订稿')
  editor.action(replaceAll(next))
  expect(editor.action(getMarkdown()).trim()).toBe(next)
  editor.action(ctx => {
    const view = ctx.get(editorViewCtx)
    const fieldView = view.props.nodeViews?.aimd_field
    expect(fieldView).toBeTypeOf('function')
    view.setProps({ nodeViews: updatedCodeViews(view, true, 'zh-CN') })
    expect(view.props.nodeViews?.aimd_field).toBe(fieldView)
  })
  expect(root.querySelector('.aimd-field-chip')?.textContent).toContain('observation')
  expect(root.querySelector('details.aimd-diagram-source')).toBeNull()
  expect(root.querySelector('pre[data-language="mermaid"]')?.hasAttribute('hidden')).toBe(true)
  expect(root.querySelector('.aimd-mermaid')?.textContent).toContain('修订稿')
  expect(editor.action(getMarkdown()).trim()).toBe(next)
})
