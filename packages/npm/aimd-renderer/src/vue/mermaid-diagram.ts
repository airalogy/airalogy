import { computed, defineComponent, h, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { diagramPng, renderDiagram } from './mermaid-engine'

const messages = {
  en: {
    title: 'Mermaid diagram', fit: 'Fit to width', expand: 'Actual size',
    invalid: 'Could not display this diagram. Check the Mermaid source.',
    pngError: 'Could not export PNG. Try SVG.', download: 'Download',
  },
  zh: {
    title: 'Mermaid 图表', fit: '适应宽度', expand: '查看原始尺寸',
    invalid: '图表无法显示，请检查 Mermaid 源码。',
    pngError: 'PNG 导出失败，请尝试 SVG。', download: '下载',
  },
}

/** Render only in a browser. Keep server output and failed diagrams readable. */
export const AimdMermaidDiagram = defineComponent({
  name: 'AimdMermaidDiagram',
  props: {
    code: { type: String, required: true },
    locale: String,
    sourceVisible: Boolean,
  },
  setup(props) {
    const host = ref<HTMLElement>()
    const width = ref(0)
    const natural = ref(0)
    const full = ref(false)
    const image = ref('')
    const failed = ref(false)
    const exporting = ref(false)
    const pngError = ref(false)
    const labels = computed(() => props.locale?.toLowerCase().startsWith('zh') ? messages.zh : messages.en)
    const diagramWidth = computed(() => width.value ? Math.max(600, Math.min(1600, width.value)) : 0)
    let observer: ResizeObserver | undefined
    onMounted(() => {
      const measure = () => { width.value = Math.max(0, (host.value?.clientWidth ?? 0) - 2) }
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(measure)
        observer.observe(host.value!)
        measure()
      }
      else {
        measure()
        width.value ||= 800
      }
    })
    onBeforeUnmount(() => observer?.disconnect())

    watch([() => props.code, diagramWidth], ([code, size], previous, cleanup) => {
      // Keep the last image during resizing. Hiding it could toggle a scrollbar
      // and trigger an endless resize loop. Never keep it for different code.
      if (code !== previous[0]) {
        image.value = ''
        natural.value = 0
        full.value = failed.value = pngError.value = false
      }
      if (!size || !code.trim()) return
      let current = true
      const timer = setTimeout(async () => {
        try {
          const url = await renderDiagram(code, size, () => current)
          if (current && url) {
            failed.value = false
            image.value = url
          }
        }
        catch {
          if (current) failed.value = true
        }
      }, 120)
      cleanup(() => {
        current = false
        clearTimeout(timer)
      })
    })

    async function savePng() {
      if (exporting.value || !image.value) return
      exporting.value = true
      pngError.value = false
      const original = image.value
      try {
        const blob = await diagramPng(original)
        if (!host.value || image.value !== original) return
        const url = URL.createObjectURL(blob)
        try {
          const link = document.createElement('a')
          link.href = url
          link.download = 'mermaid.png'
          link.click()
        }
        finally {
          setTimeout(() => URL.revokeObjectURL(url), 1000)
        }
      }
      catch {
        if (original === image.value) pngError.value = true
      }
      finally {
        exporting.value = false
      }
    }

    return () => {
      const text = labels.value
      const title = props.code.match(/^[ \t]*title[ \t]+(\S.*)$/im)?.[1]?.trim() || text.title
      const wide = natural.value > width.value
      const expanded = wide && full.value
      return h('div', { class: 'aimd-mermaid', ref: host }, !image.value || failed.value
        ? [
            failed.value && h('p', { role: 'status' }, text.invalid),
            !props.sourceVisible && h('pre', [h('code', { class: 'language-mermaid' }, props.code)]),
          ]
        : [
            h('div', {
              class: ['aimd-mermaid__viewport', { 'aimd-mermaid__viewport--full': expanded }],
              role: 'group', 'aria-label': title, tabindex: expanded ? 0 : undefined,
            }, [h('img', {
              key: image.value, src: image.value, alt: title, draggable: false,
              onLoad: (e: Event) => { natural.value = (e.target as HTMLImageElement).naturalWidth },
              onError: () => { failed.value = true },
            })]),
            h('div', { class: 'aimd-mermaid__tools' }, [
              wide && h('button', {
                type: 'button', 'aria-pressed': expanded, onClick: () => { full.value = !full.value },
              }, expanded ? text.fit : text.expand),
              pngError.value && h('span', { role: 'alert' }, text.pngError),
              h('a', { href: image.value, download: 'mermaid.svg', 'aria-label': text.download + ' SVG' }, 'SVG'),
              h('button', { type: 'button', 'aria-label': text.download + ' PNG', disabled: exporting.value, onClick: savePng }, 'PNG'),
            ]),
          ])
    }
  },
})
