# Host Integration

Use the host-integration APIs when AIMD needs to render through your own preview components instead of the default HTML output.

For ordinary Vue previews and readonly record reports, prefer the shared `AimdMarkdownPreview` component before creating host-specific Markdown preview code:

```vue
<script setup lang="ts">
import { AimdMarkdownPreview } from "@airalogy/aimd-renderer/vue"
</script>

<template>
  <AimdMarkdownPreview
    :content="protocolContent"
    :readonly-record-data="record"
    :resolve-asset="resolveAsset"
  />
</template>
```

`AimdMarkdownPreview` loads the shared renderer styles, accepts asynchronous relative URL resolution through `resolveUrl`, and can receive a host Mermaid component through `mermaidComponent`. The exposed `env`, `fields`, `rootElement`, and `reload` values cover field parsing and host selection-menu integration without duplicating the render pipeline.

## Mermaid diagrams

Vue previews load Mermaid on demand for flowcharts, Gantt charts and other diagrams with Unicode labels. Static HTML and server rendering keep the original code block.

`AimdMarkdownPreview` and `renderToVue` recognize fenced `mermaid` code by default. Set `renderOptions.mermaid` or the `mermaid` option of `renderToVue` to `false` to keep the source. A host can still supply `mermaidComponent` or a custom `pre` renderer.

```mermaid
gantt
    title Review schedule
    dateFormat YYYY-MM-DD
    axisFormat %m/%d
    tickInterval 1day
    todayMarker off
    section Planning
    Collect examples :done, examples, 2026-12-25, 4d
    Review features :review, after examples, 2d
    section Milestone
    Team review :milestone, 2026-12-31, 0d
```

Select **Actual size** to scroll across a diagram on small screens. Download SVG or PNG for sharing. If rendering fails, the source remains visible. Dates and dependencies come from the file without a project database.

## Host Custom Elements

When integrating AIMD into a host application with its own preview components, use `aimdElementRenderers` to replace the default HTML for specific AIMD nodes:

```ts
import {
  createCustomElementAimdRenderer,
  renderToHtml,
} from "@airalogy/aimd-renderer"

const { html } = await renderToHtml("{{step|verify, 2, title='Verify Output', check=True}}", {
  groupStepBodies: true,
  aimdElementRenderers: {
    step: createCustomElementAimdRenderer("step-card", (node) => {
      const stepNode = node as any
      return {
        "step-id": stepNode.id,
        "step-number": stepNode.step,
        title: stepNode.title,
        level: String(stepNode.level),
        "has-check": stepNode.check ? "true" : undefined,
      }
    }, {
      container: true,
      stripDefaultChildren: true,
    }),
  },
})
```

Set `groupStepBodies: true` when the host element should receive following block content as slot/body children. Default AIMD metadata (`data-aimd-*`) is preserved, and step nodes keep parsed kwargs such as `title`, `subtitle`, `checked_message`, and `result` for host-side adapters.

## Reusable Step Card UI

If you want a ready-made Vue rendering surface instead of mapping to your own custom element, use `createStepCardRenderer()` together with `renderToVue`:

```ts
import { createStepCardRenderer, renderToVue } from "@airalogy/aimd-renderer"

const { nodes } = await renderToVue(content, {
  groupStepBodies: true,
  aimdRenderers: {
    step: createStepCardRenderer(),
  },
})
```

This gives you a renderer-level step card with number badge, title, subtitle, result/check badges, and grouped body content. Host apps can still override it later with a custom AIMD renderer or element renderer.

## Styles

Renderer styles are loaded automatically when calling async render APIs (`renderToHtml` / `renderToVue`) in browser environments. The stylesheet includes KaTeX base styles for math output and AIMD renderer UI styles.

If you need full control of style loading, import `@airalogy/aimd-renderer/styles` manually.

## Read-only report presentation

Read-only Record reports open in the detailed presentation. Select the compact presentation for text-first reading. Both show the checkpoint label, title and saved status. Set `recordPresentation="detailed"` (default) or `"compact"` on `AimdRecordReport` or on `AimdMarkdownPreview` with `readonlyRecordData`. Detailed presentation emphasizes step hierarchy and recorded values. Switching preserves document nodes, field references and saved state.

## Protocol tasks

Read-only rendering shows a task’s title (or identifier) and role. Its stable identifier is available on the rendered task element. Previewing has no dispatch side effects.

`{{task|review_results, title="Review results", role="reviewer"}}`

Task declarations display their title, identifier and optional role in protocol previews and record views. Pass the original AIMD to both views. Inline and fenced code examples remain literal.

## Field typography

Renderer and Recorder share two CSS custom properties. Set `--aimd-field-name-weight` (default 500) for variable names and `--aimd-action-title-weight` (default 600) for step, checkpoint and task titles on the surrounding container. Identifiers and roles keep their own secondary styles.
