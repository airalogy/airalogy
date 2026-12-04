import type { Node } from '@milkdown/kit/prose/model'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import { embeddedImages, imageControls, type EmbeddedImage, type ImageLabels } from './embeddedImages'

type Match = EmbeddedImage & { imageNode: boolean }
const key = new PluginKey<{ matches: Match[], expanded: Set<number>, decorations: DecorationSet }>('aimd-embedded-images')

// Unchanged ProseMirror nodes keep their identity across transactions.
const imageCache = new WeakMap<Node, EmbeddedImage[]>()
function scan(doc: Node) {
  const matches: Match[] = []
  doc.descendants((node, pos) => {
    const imageNode = node.type.name === 'image'
    const text = imageNode ? node.attrs.src : node.text
    if (typeof text !== 'string') return
    let images = imageCache.get(node)
    if (!images) {
      images = embeddedImages(text)
      imageCache.set(node, images)
    }
    for (const image of images) {
      matches.push({ ...image, imageNode, from: pos + (imageNode ? 0 : image.from), to: pos + (imageNode ? node.nodeSize : image.to) })
    }
  })
  return matches
}

export function embeddedImagePlugin(labels: () => ImageLabels) {
  function build(doc: Node, matches: Match[], expanded: Set<number>) {
    const decorations: Decoration[] = []
    for (const match of matches) {
      const open = expanded.has(match.from)
      if (!open && !match.imageNode)
        decorations.push(Decoration.inline(match.from, match.to, { style: 'display:none' }))
      decorations.push(Decoration.widget(match.imageNode ? match.to : match.from, (view) => {
        const controls = imageControls(match, labels(), open, () => {
          view.dispatch(view.state.tr.setMeta(key, match.from))
          view.dom.querySelector<HTMLButtonElement>('[data-aimd-image-pos="' + match.from + '"] button')?.focus()
        })
        controls.dataset.aimdImagePos = String(match.from)
        if (match.imageNode && open) {
          const source = document.createElement('code')
          source.className = 'aimd-embedded-image-raw'
          source.textContent = match.uri
          controls.append(source)
        }
        return controls
      }, { side: match.imageNode ? 1 : -1, stopEvent: () => true, ignoreSelection: true }))
    }
    return { matches, expanded, decorations: DecorationSet.create(doc, decorations) }
  }
  return $prose(() => new Plugin({
    key,
    state: {
      init: (_, state) => build(state.doc, scan(state.doc), new Set()),
      apply(tr, previous) {
        const toggle = tr.getMeta(key)
        const matches = tr.docChanged ? scan(tr.doc) : previous.matches
        const expanded = tr.docChanged
          ? new Set([...previous.expanded].map(pos => tr.mapping.map(pos)).filter(pos => matches.some(m => m.from === pos)))
          : new Set(previous.expanded)
        if (typeof toggle === 'number') {
          if (expanded.has(toggle)) expanded.delete(toggle)
          else expanded.add(toggle)
        } else if (tr.selectionSet && tr.selection.empty) {
          const inside = matches.find(m => !m.imageNode && m.from < tr.selection.from && tr.selection.from < m.to)
          if (inside) expanded.add(inside.from)
        }
        if (!tr.docChanged && toggle === undefined && expanded.size === previous.expanded.size) return previous
        return build(tr.doc, matches, expanded)
      },
    },
    props: { decorations: state => key.getState(state)?.decorations },
  }))
}
