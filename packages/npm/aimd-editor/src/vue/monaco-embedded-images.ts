import type { editor, IRange } from 'monaco-editor'
import { embeddedImages, imageControls, type EmbeddedImage, type ImageLabels } from './embeddedImages'

type FoldableEditor = editor.IStandaloneCodeEditor & { setHiddenAreas(ranges: IRange[], owner: object): void }

// Monaco folds logical lines. The zone keeps the Markdown/YAML on either side
// readable, while copy, search, edits and undo still address the original model.
export function installSourceImageFolds(editor: FoldableEditor, fallback: HTMLElement, labels: () => ImageLabels) {
  const owner = {}
  const expanded = editor.createDecorationsCollection()
  const layer = document.createElement('div')
  layer.className = 'aimd-source-image-layer'
  const widget = { getId: () => 'aimd.embedded-images', getDomNode: () => layer, getPosition: () => null }
  editor.addOverlayWidget(widget)
  function positionLayer() {
    const layout = editor.getLayoutInfo()
    layer.style.left = layout.contentLeft + 'px'
    layer.style.width = layout.contentWidth + 'px'
    layer.style.height = layout.height + 'px'
  }
  positionLayer()
  const layout = editor.onDidLayoutChange(positionLayer)
  let zones: string[] = []
  let previousRows = new Map<number, { text: string, images: EmbeddedImage[] }>()
  const lineRange = (line: number): IRange => ({ startLineNumber: line, endLineNumber: line, startColumn: 1, endColumn: 1 })
  function render(focusLine?: number) {
    const model = editor.getModel()
    const container = editor.getDomNode()
    if (!model || !container) return
    const open = new Set(expanded.getRanges().map(range => range.startLineNumber))
    const rows: { line: number, text: string, images: EmbeddedImage[] }[] = []
    for (let line = 1; line <= model.getLineCount(); line++) {
      const text = model.getLineContent(line)
      const previous = previousRows.get(line)
      const images = previous?.text === text ? previous.images : embeddedImages(text)
      if (images.length) rows.push({ line, text, images })
    }
    previousRows = new Map(rows.map(row => [row.line, row]))
    if (!rows.length && !zones.length && !fallback.childElementCount) return
    layer.replaceChildren()
    const hidden = rows.filter(row => !open.has(row.line))
    // Monaco requires one visible line. For an image-only document put the
    // same summary beside the editor until the user opens a line.
    const onlyImages = hidden.length === model.getLineCount()
    fallback.hidden = !onlyImages
    fallback.replaceChildren()
    container.style.display = onlyImages ? 'none' : ''
    editor.setHiddenAreas(onlyImages ? [] : hidden.map(row => lineRange(row.line)), owner)
    editor.changeViewZones(accessor => {
      for (const id of zones) accessor.removeZone(id)
      zones = []
      for (const { line, text, images } of rows) {
        const row = document.createElement('div')
        row.className = 'aimd-source-image-line'
        row.dataset.imageLine = String(line)
        let last = 0
        for (const image of images) {
          if (!open.has(line)) row.append(text.slice(last, image.from))
          row.append(imageControls(image, labels(), open.has(line), () => {
            if (open.has(line)) open.delete(line)
            else open.add(line)
            expanded.set([...open].map(n => ({ range: lineRange(n), options: {} })))
            render(line)
          }))
          last = image.to
        }
        if (!open.has(line)) row.append(text.slice(last))
        if (onlyImages) fallback.append(row)
        else {
          // Monaco marks its view-zone wrapper aria-hidden. Reserve the space
          // there and put the interactive controls in its accessible overlay.
          layer.append(row)
          zones.push(accessor.addZone({
            afterLineNumber: line - 1, heightInPx: 36, showInHiddenAreas: true,
            domNode: document.createElement('div'),
            onDomNodeTop(top) {
              row.style.top = top + 'px'
              row.hidden = top <= -36 || top >= editor.getLayoutInfo().height
            },
          }))
        }
      }
    })
    if (focusLine) {
      editor.layout()
      const root = onlyImages ? fallback : container
      root.querySelector<HTMLButtonElement>(`[data-image-line="${focusLine}"] button`)?.focus({ preventScroll: true })
    }
  }
  render()
  const changes = editor.onDidChangeModelContent(event => {
    if (event.isFlush) expanded.clear()
    else if (event.changes.every(({ range, text }) =>
      range.startLineNumber === range.endLineNumber && !/[\r\n]/.test(text)
      && !previousRows.has(range.startLineNumber)
      && !/data:image\//i.test(editor.getModel()!.getLineContent(range.startLineNumber)),
    )) return
    render()
  })
  const models = editor.onDidChangeModel(() => { expanded.clear(); render() })
  return {
    refresh: render,
    dispose() {
      layout.dispose()
      editor.removeOverlayWidget(widget)
      changes.dispose()
      models.dispose()
      expanded.clear()
      editor.setHiddenAreas([], owner)
      editor.changeViewZones(accessor => zones.forEach(id => accessor.removeZone(id)))
    },
  }
}
