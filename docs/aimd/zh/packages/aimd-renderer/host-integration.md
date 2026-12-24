# 宿主集成

当 AIMD 需要通过你自己的预览组件来渲染，而不是使用默认 HTML 输出时，使用这些宿主集成 API。

对于普通 Vue 预览和只读 Record 报告，优先使用共享的 `AimdMarkdownPreview` 组件，不要先在宿主应用里另写一套 Markdown preview：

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

`AimdMarkdownPreview` 会加载共享 renderer 样式，通过 `resolveUrl` 接收异步相对 URL 解析，也可以通过 `mermaidComponent` 注入宿主 Mermaid 组件。组件暴露的 `env`、`fields`、`rootElement` 与 `reload` 足以支持字段解析和宿主文本选择菜单，无需复制渲染流程。

## Mermaid 图表

Vue 预览会按需加载 Mermaid，支持流程图、甘特图和中英文标签。静态 HTML 和服务端渲染保留原始代码块。

`AimdMarkdownPreview` 与 `renderToVue` 默认识别语言为 `mermaid` 的围栏。设置 `renderOptions.mermaid` 或 `renderToVue` 的 `mermaid` 为 `false` 可保留源码。`mermaidComponent` 或自定义 `pre` 渲染器仍可接管显示。

```mermaid
gantt
    title 评审安排
    dateFormat YYYY-MM-DD
    axisFormat %m/%d
    tickInterval 1day
    todayMarker off
    section 需求评审
    工作实例整理 :done, examples, 2026-12-25, 4d
    功能核查 :review, after examples, 2d
    section 里程碑
    周会评审 :milestone, 2026-12-31, 0d
```

在窄屏上点「查看原始尺寸」可以横向浏览。可下载 SVG 或 PNG。图表绘制失败时保留源码。排期来自文档本身，不需要连接项目数据库。

## 宿主自定义元素

当 AIMD 需要接入宿主应用自己的预览组件时，可以通过 `aimdElementRenderers` 把特定 AIMD 节点的默认 HTML 替换成自定义元素：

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

如果希望宿主元素把后续块级正文当作 slot / body 内容接收，请启用 `groupStepBodies: true`。默认 AIMD 元数据（`data-aimd-*`）仍会保留，步骤节点的 `title`、`subtitle`、`checked_message`、`result` 等 kwargs 也会保存在节点元数据中，供宿主自定义渲染读取。

## 可复用 Step Card UI

如果你不想自己映射自定义元素，而是希望直接拿到一套可用的 Vue 步骤卡片渲染，可以把 `createStepCardRenderer()` 与 `renderToVue` 配合使用：

```ts
import { createStepCardRenderer, renderToVue } from "@airalogy/aimd-renderer"

const { nodes } = await renderToVue(content, {
  groupStepBodies: true,
  aimdRenderers: {
    step: createStepCardRenderer(),
  },
})
```

它会生成带编号徽标、标题、副标题、结果 / 勾选徽标以及步骤正文分组内容的 step-card。宿主应用后续仍然可以通过自定义 AIMD renderer 或 element renderer 覆盖它。

## 样式

在浏览器环境中调用异步渲染 API（`renderToHtml` / `renderToVue`）时，会自动加载 renderer 样式。这个样式表包含数学公式所需的 KaTeX 基础样式，也包含 AIMD renderer UI 样式。

如果你需要完全控制样式加载，也可以手动引入 `@airalogy/aimd-renderer/styles`。

## 只读报告的显示方式

只读记录报告默认使用详细视图，也可以切换为简洁视图。两种视图都依次显示“检查点”、标题和已保存的状态。 在 `AimdRecordReport` 或带 `readonlyRecordData` 的 `AimdMarkdownPreview` 上设置 `recordPresentation="detailed"`（默认）或 `"compact"`。详细视图突出步骤层级和记录值。切换时保留文档节点、字段引用和已保存的状态。

## Protocol 待办

只读渲染展示待办标题（或标识）及角色。渲染元素保留稳定标识。预览只展示声明。

`{{task|review_results, title="Review results", role="reviewer"}}`

协议预览与记录正文中的任务标记显示标题、标识符和可选角色。两个视图都应传入原始 AIMD。行内代码和围栏代码块中的示例保留原文。

## 字段标题字重

Renderer 和 Recorder 共用两个 CSS 变量。在宿主容器上设置 `--aimd-field-name-weight` 可调整变量名的字重，默认 500。设置 `--aimd-action-title-weight` 可一起调整步骤、检查点和任务标题的字重，默认 600。标识符和角色保留各自的辅助文字样式。
