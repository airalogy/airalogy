let sequence = 0

// Mermaid's site configuration is global. Serialize configuration and rendering,
// including diagrams in different previews and editors on the same page.
let pending = Promise.resolve()

export function renderDiagram(code: string, width: number, current: () => boolean) {
  const job = pending.then(async () => {
    if (!current()) return
    const { default: mermaid } = await import("mermaid")
    if (!current()) return
    mermaid.initialize({
      themeVariables: {
        sectionBkgColor: "#c6dcfa",
        sectionBkgColor2: "#c6dcfa",
        altSectionBkgColor: "#ffffff",
        gridColor: "#c5d1e1",
        taskBkgColor: "#336ab5",
        taskBorderColor: "#285da4",
        taskTextColor: "#ffffff",
        activeTaskBkgColor: "#d3e5ff",
        activeTaskBorderColor: "#4282d6",
        taskTextDarkColor: "#122f59",
        doneTaskBkgColor: "#c9efe2",
        doneTaskBorderColor: "#48a88c",
        taskTextOutsideColor: "#153254",
      },
      gantt: { fontSize: 13, sectionFontSize: 13, barHeight: 24, barGap: 8, leftPadding: 92, rightPadding: 86 },
      startOnLoad: false,
      securityLevel: "strict",
      htmlLabels: false,
      suppressErrorRendering: true,
    })
    // Gantt measures its parent. A hidden tab or narrow phone must not collapse
    // the chart. Use a real layout box, then present the result as an image.
    const stage = document.createElement("div")
    Object.assign(stage.style, { position: "fixed", top: "0", left: "-10000px", visibility: "hidden", width: `${width}px` })
    document.body.append(stage)
    try {
      const { svg } = await mermaid.render(`aimd-mermaid-${++sequence}`, code, stage)
      return imageSource(svg)
    }
    finally {
      stage.remove()
    }
  })
  pending = job.then(() => {}, () => {})
  return job
}

function imageSource(svg: string) {
  // Use the SVG's actual viewBox for intrinsic image and download dimensions.
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml")
  const root = doc.documentElement
  if (!(root instanceof SVGSVGElement) || doc.querySelector("parsererror"))
    throw new Error("Invalid SVG")
  const { x, y, width, height } = root.viewBox.baseVal
  if (width > 0 && height > 0) {
    root.setAttribute("width", String(Math.ceil(width)))
    root.setAttribute("height", String(Math.ceil(height)))
    const background = doc.createElementNS(root.namespaceURI, "rect")
    for (const [key, value] of Object.entries({ x, y, width, height, fill: "white" }))
      background.setAttribute(key, String(value))
    root.prepend(background)
  }
  // FileReader encodes UTF-8 bytes and keeps the image self-contained for print.
  const blob = new Blob([new XMLSerializer().serializeToString(root)], { type: "image/svg+xml" })
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

export async function diagramPng(url: string): Promise<Blob> {
  const img = new Image()
  img.src = url
  await img.decode()
  // Bound memory for unusually large diagrams, independently of screen width.
  const scale = Math.min(2, 8192 / Math.max(img.naturalWidth, img.naturalHeight), Math.sqrt(16000000 / (img.naturalWidth * img.naturalHeight)))
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.floor(img.naturalWidth * scale))
  canvas.height = Math.max(1, Math.floor(img.naturalHeight * scale))
  const ctx = canvas.getContext("2d")
  if (!ctx)
    throw new Error("Canvas unavailable")
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"))
  if (!png)
    throw new Error("PNG unavailable")
  return png
}
