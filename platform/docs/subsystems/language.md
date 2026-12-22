# Language and reading in plugins

An account can use Chinese controls, read English letters and see bilingual terms. The same preferences follow the reader across labs. The host selects names, passages and terminology for the current lab and project. Keep the original object for edits, commands, citations, exports and audit history.

## Render a reading view

Trusted pages receive `ctx.language`. Widgets and utilities use `ctx.host?.language`. Both are optional for older hosts. Re-render when the context changes. Use `t` for interface labels, `display` for short content and `readingView` for prose.

```ts
import { readingView, type PluginPageContext } from "@airalogy/plugin-sdk-web"

function renderLetter(ctx: PluginPageContext, subject: string, body: string) {
  const lang = ctx.language
  const labels = { letter: { "zh-CN": "信件" } }
  const title = document.createElement("h2")
  title.textContent = lang?.display("title", subject) ?? subject
  const article = document.createElement("article")
  article.setAttribute("aria-label", lang?.t("letter", "Letter", labels) ?? "Letter")
  const source = document.createElement("p")
  source.textContent = body
  article.append(title, readingView(document, lang, body, source))
  return article
}
```

Use `read` to inspect a translation’s original text, display text and origin. Use `term("genetics.penetrance", "penetrance")` for a concept label and optional teaching note. Keep codes, units and IDs literal. Sandboxed pages get the interface locale from `window.AiralogySandboxHost.locale` and the `airalogy:locale` event.

## Add a public example

The shell bundles every file in [examples/languages](../../examples/languages). Use public teaching content only. The file name is the lab slug. Its `lab` catalog applies to the lab and `projects[projectSlug]` supplies overrides. Short entries match the field and source text exactly. For prose, store `sha256:` followed by `sha256Utf8Hex(original)` from `@airalogy/spec/jcs`. Preserve every space and newline. Editing the original invalidates the match.

## Enable optional model translation

The default is English controls and original content with AI off. In an approved project, enable the LLM plugin and configure `LLM_BASE_URL`, `LLM_API_KEY` and `LLM_MODEL` in project secrets. Set `LLM_TRANSLATION_PROJECT_ID` to that project's exact ID. The base URL must use HTTPS or local loopback HTTP. The provider appends `/chat/completions`.

The reader selects a translated or bilingual mode and enables **Use project AI on request**. Only offer translation on an explicit click. The button sends the entire displayed passage, up to 8,000 characters. The host labels model output as unreviewed, renders it as text and caches it in memory for this context. A failed request or a detected mismatch in protected values leaves the original visible. These checks cannot establish scientific accuracy.

See the [preference contract](../../../kernel/packages/spec/src/language.ts), [web SDK](../../../kernel/packages/plugin-sdk-web/src/language.ts) and [Mendel examples and tests](../../packages/web-shell/tests/language.test.ts).
