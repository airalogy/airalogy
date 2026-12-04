import './embeddedImages.css'
import type { AimdEditorMessages } from './locales'

export type ImageLabels = AimdEditorMessages['embeddedImage']
export interface EmbeddedImage {
  from: number
  to: number
  uri: string
  format: string
  bytes: number
}

// Match contiguous data URLs, leaving Markdown/YAML punctuation and neighboring text alone.
export function embeddedImages(text: string): EmbeddedImage[] {
  if (!/data:image\//i.test(text)) return []
  const pattern = /\bdata:image\/([\w.+-]+)(?:;[\w.-]+=[\w.%+-]+)*;base64,([a-z\d+/]{80,}={0,2})(?=$|[\s<>"'()\[\]`])/gi
  return Array.from(text.matchAll(pattern), match => ({
    from: match.index!,
    to: match.index! + match[0].length,
    uri: match[0],
    format: match[1].toUpperCase(),
    bytes: Math.floor(match[2].replace(/=+$/, '').length * 3 / 4),
  }))
}

export function imageControls(image: EmbeddedImage, labels: ImageLabels, expanded: boolean, toggle: () => void) {
  const controls = document.createElement('span')
  controls.className = 'aimd-embedded-image'
  controls.contentEditable = 'false'
  const summary = document.createElement('span')
  summary.textContent = labels.summary(image.format, image.bytes < 1024 ? image.bytes + ' B' : Math.ceil(image.bytes / 1024) + ' KiB')
  const disclosure = document.createElement('button')
  disclosure.type = 'button'
  disclosure.textContent = expanded ? labels.collapse : labels.expand
  disclosure.setAttribute('aria-expanded', String(expanded))
  disclosure.onclick = toggle
  const copy = document.createElement('button')
  copy.type = 'button'
  copy.textContent = labels.copy
  const status = document.createElement('span')
  status.setAttribute('role', 'status')
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(image.uri)
      status.textContent = labels.copied
    } catch {
      // Insecure origins and denied clipboard permissions still allow manual copy.
      const raw = document.createElement('textarea')
      raw.readOnly = true
      raw.value = image.uri
      raw.setAttribute('aria-label', labels.copy)
      controls.querySelector('textarea')?.remove()
      controls.append(raw)
      raw.focus()
      raw.select()
      status.textContent = labels.manualCopy
    }
  }
  controls.append(summary, disclosure, copy, status)
  return controls
}
