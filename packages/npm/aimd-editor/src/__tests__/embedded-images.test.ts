import { describe, expect, it, vi } from 'vitest'
import { Editor, defaultValueCtx, editorViewCtx, rootCtx } from '@milkdown/kit/core'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { getMarkdown } from '@milkdown/kit/utils'
import { embeddedImages, imageControls } from '../vue/embeddedImages'
import { embeddedImagePlugin } from '../vue/milkdown-embedded-images'
import { createAimdEditorMessages } from '../vue/locales'

const url = 'data:image/png;base64,' + 'AB+/'.repeat(25000) + 'AA=='
const labels = createAimdEditorMessages('en-US').embeddedImage

describe('embedded image display', () => {
  it('returns exact image ranges, including parameters and padding, without consuming neighboring markup', () => {
    const text = `![left](${url} "title")\n  src: "${url.replace('png;', 'svg+xml;charset=utf-8;')}"\n  caption: More`
    const matches = embeddedImages(text)
    expect(matches.map(image => text.slice(image.from, image.to))).toEqual([url, url.replace('png;', 'svg+xml;charset=utf-8;')])
    expect(matches[0].bytes).toBe(75001)
    expect(embeddedImages('data:text/plain;base64,' + 'A'.repeat(128))).toEqual([])
    expect(embeddedImages('data:image/png;base64,AAAA')).toEqual([])
    expect(embeddedImages(url + '%2F')).toEqual([])
  })

  it('keeps image attributes, the fig caption, source and undo history intact on display operations', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const source = `![sample](${url})\n\n\`\`\`fig\nid: sample\nsrc: ${url}\ncaption: Still visible\n\`\`\`\n`
    const editor = await Editor.make().config(ctx => {
      ctx.set(rootCtx, host)
      ctx.set(defaultValueCtx, source)
    }).use(commonmark).use(embeddedImagePlugin(() => labels)).create()
    try {
      const markdown = editor.action(getMarkdown())
      const view = editor.action(ctx => ctx.get(editorViewCtx))
      const original = view.state.doc
      const buttons = host.querySelectorAll<HTMLButtonElement>('button[aria-expanded=false]')
      expect(buttons).toHaveLength(2)
      expect(host.querySelector('img')?.getAttribute('src')).toBe(url)
      expect(host.querySelector('pre span[style*="display"]')?.textContent).toBe(url)
      buttons[1].click()
      expect(host.querySelector('pre span[style*="display"]')).toBeNull()
      host.querySelector<HTMLButtonElement>('pre button[aria-expanded=true]')!.click()
      expect(view.state.doc).toBe(original)
      expect(editor.action(getMarkdown())).toBe(markdown)
      expect(markdown.split(url)).toHaveLength(3)
      expect(markdown).toContain('caption: Still visible')
    } finally {
      await editor.destroy()
      host.remove()
    }
  })

  it('copies the full URL and offers selected text if clipboard access fails', async () => {
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    try {
      const controls = imageControls(embeddedImages(url)[0], labels, false, () => {})
      const copy = controls.querySelectorAll('button')[1]
      copy.click()
      await vi.waitFor(() => expect(controls.textContent).toContain(labels.copied))
      expect(write).toHaveBeenCalledWith(url)
      write.mockRejectedValue(new Error('Clipboard unavailable'))
      copy.click()
      await vi.waitFor(() => expect(controls.querySelector('textarea')?.value).toBe(url))
    } finally { write.mockRestore() }
  })
})
