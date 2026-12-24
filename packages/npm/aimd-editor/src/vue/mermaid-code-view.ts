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
    if (readonly) (pre as HTMLElement).hidden = true
    dom.append(pre, preview)
    const draw = (code: string) => render(h(AimdMermaidDiagram, { code, locale, sourceVisible: !readonly }), preview)
    draw(node.textContent)
    return {
      dom,
      contentDOM,
      update(next) {
        if (!node.sameMarkup(next)) return false
        draw(next.textContent)
        return true
      },
      stopEvent: event => preview.contains(event.target as Node),
      ignoreMutation: mutation => preview.contains(mutation.target),
      destroy: () => render(null, preview),
    }
  }
}
