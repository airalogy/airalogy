import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { renderToHtml, renderToVue } from '../dist/index.js'

const chart = '```mermaid\ngantt\n  title 评审计划\n  工作实例 :a, 2026-12-25, 4d\n```'
const body = chart + '\n\n```not-mermaid\nkeep source\n```'
const ssr = async (options) => {
  const { nodes } = await renderToVue(body, options)
  return renderToString(createSSRApp({ render: () => h('article', nodes) }))
}

for (const format of ['aimd', 'md']) {
  test(`${format} keeps standalone Mermaid source for HTML and server rendering`, async () => {
    const html = (await renderToHtml(body, { format })).html
    assert.match(html, /language-mermaid/)
    assert.match(html, /评审计划/)
    const vue = await ssr({ format })
    assert.equal(vue.match(/class="aimd-mermaid"/g)?.length, 1)
    assert.match(vue, /工作实例/)
    assert.match(vue, /keep source/)
    assert.doesNotMatch(vue, /<script|<svg|<img/)
    assert.doesNotMatch(await ssr({ format, mermaid: false }), /class="aimd-mermaid"/)
    const host = await ssr({ format, elementRenderers: { pre: () => h('div', 'host') } })
    assert.doesNotMatch(host, /class="aimd-mermaid"/)
    assert.match(host, /host/)
  })
}
