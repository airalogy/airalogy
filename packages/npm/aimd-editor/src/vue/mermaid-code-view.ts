import { AimdMermaidDiagram } from '@airalogy/aimd-renderer'
import { DOMSerializer } from '@milkdown/kit/prose/model'
import type { EditorView, NodeViewConstructor } from '@milkdown/kit/prose/view'
import { $view } from '@milkdown/kit/utils'
import { h, render } from 'vue'
import { codeBlockMetadataSchema } from './milkdown-code-block-metadata'

// Milkdown merges registered views before applying editor view options.
// Replacing nodeViews there would discard the editor and recorder field views.
export function mermaidViewPlugin(readonly: boolean, locale?: string) {
  return $view(codeBlockMetadataSchema.node, () => mermaidCodeView(readonly, locale))
}

export function updatedCodeViews(view: EditorView, readonly: boolean, locale?: string) {
  return { ...view.props.nodeViews, code_block: mermaidCodeView(readonly, locale) }
}

// ProseMirror owns the code and its metadata. The diagram is a sibling of
// the editable source, never copied into the serialized Markdown.
export function mermaidCodeView(readonly: boolean, locale?: string): NodeViewConstructor {
  return (node, view) => {
    const doc = view.dom.ownerDocument
    const { dom: pre, contentDOM } = DOMSerializer.renderSpec(doc, node.type.spec.toDOM!(node))
    if (node.attrs.language?.toLowerCase() !== 'mermaid' || !contentDOM) {
      return { dom: pre, contentDOM }
    }

    const dom = doc.createElement('div')
    const preview = doc.createElement('div')
    preview.contentEditable = 'false'
    preview.style.userSelect = 'none'
    const source = doc.createElement('details')
    const toggle = doc.createElement('summary')
    const caption = doc.createElement('span')
    const zh = locale?.toLowerCase().startsWith('zh')
    const setCaption = (code: string) => {
      const gantt = /^\s*gantt\s*$/im.test(code)
      const label = gantt ? (zh ? '甘特图' : 'Gantt chart') : (zh ? '图表' : 'Diagram')
      if (caption.textContent !== label) caption.textContent = label
    }
    if (readonly) {
      (pre as HTMLElement).hidden = true
      dom.append(pre, preview)
    } else {
      dom.className = 'aimd-diagram-editor'
      caption.className = 'aimd-diagram-caption'
      caption.contentEditable = 'false'
      setCaption(node.textContent)
      preview.className = 'aimd-diagram-preview'
      source.className = 'aimd-diagram-source'
      source.open = !node.textContent.trim()
      toggle.contentEditable = 'false'
      const setAction = () => {
        toggle.textContent = source.open
          ? (zh ? '收起源码' : 'Hide source')
          : (zh ? '编辑图表' : 'Edit diagram')
      }
      setAction()
      source.ontoggle = setAction
      source.append(toggle, pre)
      dom.append(caption, source, preview)
    }
    const draw = (code: string) => render(h(AimdMermaidDiagram, { code, locale, sourceVisible: !readonly }), preview)
    draw(node.textContent)
    return {
      dom,
      contentDOM,
      update(next) {
        if (!node.sameMarkup(next)) return false
        if (!readonly && next.textContent !== node.textContent) source.open = true
        if (!readonly) setCaption(next.textContent)
        node = next
        draw(next.textContent)
        return true
      },
      stopEvent: event => preview.contains(event.target as Node) || toggle.contains(event.target as Node),
      ignoreMutation: mutation => preview.contains(mutation.target)
        || toggle.contains(mutation.target) || caption.contains(mutation.target)
        || (mutation.type === 'attributes' && mutation.target === source && mutation.attributeName === 'open'),
      destroy: () => render(null, preview),
    }
  }
}
