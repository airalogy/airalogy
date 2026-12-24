import { afterEach, expect, it } from 'vitest'
import { Editor, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, rootCtx } from '@milkdown/kit/core'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { DOMParser, DOMSerializer } from '@milkdown/kit/prose/model'
import { getMarkdown, replaceAll } from '@milkdown/kit/utils'
import { mermaidCodeView } from '../vue/mermaid-code-view'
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
  const original = '```mermaid title="评审"\ngantt\n    title 初稿\n```\n\n```python\nprint(1)\n```'
  const root = document.createElement('div')
  document.body.append(root)
  const editor = await Editor.make().config(ctx => {
    ctx.set(rootCtx, root)
    ctx.set(defaultValueCtx, original)
    ctx.set(editorViewOptionsCtx, { nodeViews: { code_block: mermaidCodeView(false, 'zh-CN') } })
  }).use(commonmark).use(codeBlockMetadataSchema).create()
  editors.push(editor)
  expect(root.querySelectorAll('.aimd-mermaid')).toHaveLength(1)
  expect(root.querySelector('pre[data-language="python"]')?.textContent).toBe('print(1)')
  expect(editor.action(getMarkdown()).trim()).toBe(original)
  const next = original.replace('初稿', '修订稿')
  editor.action(replaceAll(next))
  expect(editor.action(getMarkdown()).trim()).toBe(next)
  editor.action(ctx => ctx.get(editorViewCtx).setProps({ nodeViews: { code_block: mermaidCodeView(true, 'zh-CN') } }))
  expect(root.querySelector('pre[data-language="mermaid"]')?.hasAttribute('hidden')).toBe(true)
  expect(root.querySelector('.aimd-mermaid')?.textContent).toContain('修订稿')
  expect(editor.action(getMarkdown()).trim()).toBe(next)
})
