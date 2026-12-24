# @airalogy/aimd-renderer

[![npm version](https://img.shields.io/npm/v/%40airalogy%2Faimd-renderer?logo=npm&color=cb3837)](https://www.npmjs.com/package/@airalogy/aimd-renderer)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](https://github.com/airalogy/airalogy/blob/main/LICENSE)

Rendering engine for AIMD (Airalogy Markdown): HTML output, Vue output, and field extraction.

Assigner blocks are hidden from normal rendered output by default. You can opt into collapsed or expanded assigner display when building authoring/debug views, while extracted field metadata remains available through `parseAndExtract`.
`parseAndExtract` returns the canonical core field structure, including simple `var` metadata in `fields.var_definitions`.
Default `var` and `var_table` previews render AIMD `title`, preserve the canonical field id for automation, and expose `description` plus `example`/`examples` details only on hover or keyboard focus.

Default variable, step and checkpoint previews use matching localized type badges, with blue, amber and red accents respectively. Step titles take priority over secondary IDs; checkpoint previews retain a disabled checkbox and explicitly show their type label. HTML and Vue output follow the same presentation.

> Protocol-level AIMD syntax, assigner semantics, and validation rules are normative in Airalogy docs. `@airalogy/aimd-*` docs describe how the frontend parser, renderer, and recorder implement those rules.

Checkpoint titles are optional: `{{check|safety_ready, title="Protective equipment"}}`. HTML and Vue previews display the title as text and the stable ID as secondary information. Untitled checkpoints retain their existing fallback label; following Markdown is never inferred as a title.

Read-only Record reports open in the detailed presentation. Select the compact presentation for text-first reading. Both show the checkpoint label, title and saved status.

Vue previews load Mermaid on demand for flowcharts, Gantt charts and other diagrams with Unicode labels. Static HTML and server rendering keep the original code block.

## Install

```bash
pnpm add @airalogy/aimd-renderer @airalogy/aimd-core
```

## Quick Start

```ts
import { renderToHtml, parseAndExtract } from "@airalogy/aimd-renderer"

const content = '{{var|sample_name: str, title="Sample name", description="Human-readable sample label", examples=["S-001"]}}'
const { html } = await renderToHtml(content)
const fields = parseAndExtract(content)

console.log(html)
console.log(fields)
```

## Ordinary Markdown

For a `.md` document, pass `{ format: "md" }` to the HTML or Vue renderer, or use the Vue preview directly. This mode supports GitHub Flavored Markdown and sanitizes inline HTML and links. AIMD field examples remain literal text. In HTML hosts, import `@airalogy/aimd-renderer/styles` and wrap the output in an element with the `aimd-renderer` class. The Vue preview applies the shared typography automatically.

```vue
<AimdMarkdownPreview :content="minutes" format="md" />
```

Use `format="aimd"` for protocols. This is the default.

## Workflow UI

Fenced `workflow` blocks render as structured Workflow UI panels instead of raw YAML. The renderer shows nodes, transitions, workflow-level assigners, transition inputs, target `assign` mappings, retry limits, and optional run-state overlays supplied by the host.

```ts
const { html } = await renderToHtml(workflowAimd, {
  workflowRuns: {
    parameter_optimization: {
      records: {
        prep: { data: { var: { sample_id: "S-001" } } },
      },
      node_iterations: { prep: 2 },
      executed_transitions: [{ id: "retry_after_qc_failure" }],
      transition_outputs: {
        retry_after_qc_failure: {
          retry_reason: "QC signal below threshold",
        },
      },
    },
  },
})
```

The renderer does not execute workflow assigners. Hosts can run `@airalogy/airalogy-engine` or another backend runtime, then pass returned `records`, `transition_outputs`, `executed_transitions`, `skipped_transitions`, `attempts`, and `node_iterations` into `workflowRuns[workflow.id]`.

## Review Marks

Renderer output supports CriticMarkup-style review marks in normal Markdown text:

| Purpose | AIMD source |
| --- | --- |
| Addition | `{++added text++}` |
| Deletion | `{--deleted text--}` |
| Substitution | `{~~old wording~>new wording~~}` |
| Comment | `{>>review note<<}` |
| Highlight | `{==important text==}` |

These marks render through `renderToHtml`, `renderToVue`, and readonly `AiralogyMarkdown` fields. Inline code and fenced code blocks keep the source text literal.

## Assigner Visibility

```ts
import { renderToHtml } from "@airalogy/aimd-renderer"

const { html } = await renderToHtml(content, {
  assignerVisibility: "collapsed", // "hidden" | "collapsed" | "expanded"
})
```

`assignerVisibility` defaults to `"hidden"`.

## Draft Figure Preview

Set `allowDraftFigures: true` in an authoring preview to render a closed `fig` block that has `src` but no `id`. The anonymous draft figure is not added to extracted figure metadata and receives no figure number, reference target, or temporary ID. Keep the default `false` for formal parsing and published output.

## Localization

```ts
import { renderToHtml } from "@airalogy/aimd-renderer"

const content = "{{quiz|q1}}"

const { html } = await renderToHtml(content, {
  locale: "zh-CN",
})
```

## Host Custom Elements

```ts
import {
  createCustomElementAimdRenderer,
  renderToHtml,
} from "@airalogy/aimd-renderer"

const { html } = await renderToHtml("{{step|verify, 2, title='Verify Output', check=True}}", {
  groupStepBodies: true,
  aimdElementRenderers: {
    step: createCustomElementAimdRenderer("step-card", (node) => ({
      "step-id": node.id,
      "step-number": (node as any).step,
      title: (node as any).title,
      level: String((node as any).level),
      "has-check": (node as any).check ? "true" : undefined,
    }), {
      container: true,
      stripDefaultChildren: true,
    }),
  },
})
```

This is intended for host apps that already have their own preview components and need AIMD HTML output to target those custom elements directly. Enable `groupStepBodies` when step containers should absorb following block content as their body/slot.

## Reusable Step Card UI

```ts
import { createStepCardRenderer, renderToVue } from "@airalogy/aimd-renderer"

const { nodes } = await renderToVue(content, {
  groupStepBodies: true,
  aimdRenderers: {
    step: createStepCardRenderer(),
  },
})
```

Use this when you want a ready-made Vue step-card surface without first mapping AIMD nodes into your own custom elements.

## Readonly Record Rendering

```ts
import { AimdMarkdownPreview, renderReadonlyRecordToVue } from "@airalogy/aimd-renderer"

const { nodes } = await renderReadonlyRecordToVue(protocolContent, {
  data: {
    var: {
      sample_id: { value: "S-001" },
      site_photo: "airalogy.id.file.site-photo.png",
    },
    check: { prepared: { checked: true } },
  },
}, {
  resolveAsset: ({ fileId, fieldPath }) => assets.get(fileId ?? "") ?? assets.get(fieldPath) ?? null,
})
```

Use this when a host app needs to show a completed AIMD protocol as a static document. The helper accepts either a Record payload wrapper with `data` or the `data` object itself, then renders the protocol in a readonly field context.

Vue hosts can use the ready-made `AimdMarkdownPreview` component instead of maintaining a local AIMD-aware Markdown preview. It includes canonical prose, list, table, quote, code, and media styles:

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

The component loads the canonical renderer styles itself. Use `resolveUrl` for an asynchronous host resolver for relative rendered `src`, `poster`, and `href` values, and override the built-in diagram component with `mermaidComponent` if needed. Its exposed instance includes `env`, `fields`, `rootElement`, and `reload` for host integrations that need parsed field metadata or selection UI.

`resolveAsset` lets the host map Record file ids, field paths, or archive manifest entries to `ReadonlyRecordAsset` objects. The renderer uses that mapping to show image/audio/video fields inline, render ordinary files as readonly links, and resolve Markdown image `src` values that point at Airalogy file ids. Archive readers should keep storage-specific work, such as building `blob:` URLs from `.aira` payloads, in the host app and pass only display-ready URLs into the renderer.

Readonly `AiralogyMarkdown` values are rendered through the AIMD Vue renderer, so headings, lists, nested AIMD preview tokens, and resolved Markdown image assets appear as document content instead of raw Markdown source.

## Multi-Record Views

The Vue entry point provides three readonly views backed by the field structure of one Protocol version:

- `AimdRecordTable` renders Records as rows and Protocol fields as columns, with compact defaults, a column picker, and selection of up to four Records. The picker includes **Show all columns** and **Restore default columns** for protocol fields and metadata together. Hosts retain preferences through `v-model:field-keys` and `v-model:metadata-column-keys`; optional `defaultFieldKeys` and `defaultMetadataColumnKeys` define an independent reset target.
- `AimdRecordCompare` transposes two to four selected Records into columns, compares every Protocol field by default, highlights differing fields, and can hide equal fields. Pass `fieldKeys` only when comparison should be limited to an explicit subset.
- `AimdRecordReport` renders one complete AIMD Record report through the canonical readonly renderer. Structured steps have a localized heading, such as “Step 1.1”. Numbering written in Markdown is preserved. Titled steps expose their stable ID on hover; untitled steps display the ID. Long headings wrap to the available width. Each checkpoint displays its saved checkbox state once.

In both the table and comparison views, hover a field name or focus it with the keyboard to inspect its AIMD title, canonical field id, type, description, examples, and enumerated options. The details use a viewport-level popover, so horizontally scrolling collection views do not clip the content.

```vue
<script setup lang="ts">
import { AimdRecordCompare, AimdRecordReport, AimdRecordTable } from "@airalogy/aimd-renderer/vue"
</script>

<template>
  <AimdRecordTable
    v-model:selected-record-keys="selectedKeys"
    v-model:field-keys="visibleFieldKeys"
    v-model:metadata-column-keys="visibleMetadataColumnKeys"
    :aimd="protocolContent"
    :records="records"
    @open-record="openReport"
  >
    <template #actions="{ record }">
      <button @click="openReport(record)">Open report</button>
    </template>
  </AimdRecordTable>

  <AimdRecordCompare
    :aimd="protocolContent"
    :records="selectedRecords"
  />

  <AimdRecordReport :aimd="protocolContent" :record="activeRecord" />
</template>
```

All three views share `AimdRecordValue` and the `aimd-core` Record view model, so compact number, boolean, enum, Markdown, file, `var_table`, and step/check rendering is not reimplemented by each host. Hosts continue to own API pagination, Protocol-version grouping, permissions, routing, and action slots.

Renderer styles are loaded automatically when calling async render APIs (`renderToHtml` / `renderToVue`) in browser environments. Use `@airalogy/aimd-renderer/styles` only if you want to preload or control the renderer stylesheet manually.

## Documentation

- EN: <https://airalogy.github.io/airalogy/aimd/en/packages/aimd-renderer>
- 中文: <https://airalogy.github.io/airalogy/aimd/zh/packages/aimd-renderer>
- Source docs: `docs/aimd/en/packages/aimd-renderer.md`, `docs/aimd/zh/packages/aimd-renderer.md`

## Citation

If `@airalogy/aimd-renderer` is useful in your work, please cite the Airalogy paper:

```bibtex
@misc{yang2025airalogyaiempowereduniversaldata,
      title={Airalogy: AI-empowered universal data digitization for research automation},
      author={Zijie Yang and Qiji Zhou and Fang Guo and Sijie Zhang and Yexun Xi and Jinglei Nie and Yudian Zhu and Liping Huang and Chou Wu and Yonghe Xia and Xiaoyu Ma and Yingming Pu and Panzhong Lu and Junshu Pan and Mingtao Chen and Tiannan Guo and Yanmei Dou and Hongyu Chen and Anping Zeng and Jiaxing Huang and Tian Xu and Yue Zhang},
      year={2025},
      eprint={2506.18586},
      archivePrefix={arXiv},
      primaryClass={cs.AI},
      url={https://arxiv.org/abs/2506.18586},
}
```

[Protocol tasks](../../../docs/aimd/en/packages/aimd-renderer/host-integration.md)

Task declarations display their title, identifier and optional role in protocol previews and record views. Pass the original AIMD to both views. Inline and fenced code examples remain literal.
