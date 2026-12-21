<script setup lang="ts">
import { computed, ref } from "vue";
import { BookmarkPlus, Check, ChevronRight, Code2, Copy, WrapText } from "@lucide/vue";
import type { ProtocolSummary } from "../../api.js";
import { parseMarkdownReport, type ReportBlock } from "../../utils/markdownReport.js";
import { extractSvgTitle, sanitizeSvg } from "../../utils/sanitizeSvg.js";
import CopilotRichSpans from "./CopilotRichSpans.vue";
import { copyTextToClipboard, type CopilotStageTarget } from "./types.js";

const props = defineProps<{
  source: string;
  compact?: boolean;
  protocols?: ProtocolSummary[];
  projectId?: string;
  canSaveAssets?: boolean;
}>();

const emit = defineEmits<{
  (e: "stageTarget", target: CopilotStageTarget): void;
  (e: "saveFigure", payload: { svg: string; title: string; index: number }): void;
}>();

const blocks = computed<ReportBlock[]>(() => parseMarkdownReport(props.source));
const copiedBlockKey = ref<number | null>(null);
const expandedCodeBlocks = ref<Set<number>>(new Set());
const unwrappedBlocks = ref<Set<number>>(new Set());
const showSvgSource = ref<Set<number>>(new Set());
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

const sanitizedSvgByBlock = computed<Map<number, { svg: string; title: string; index: number }>>(
  () => {
    const map = new Map<number, { svg: string; title: string; index: number }>();
    let figIdx = 0;
    blocks.value.forEach((blk, idx) => {
      if (blk.kind === "code" && blk.lang.trim().toLowerCase() === "svg") {
        const clean = sanitizeSvg(blk.code);
        if (clean) {
          figIdx += 1;
          map.set(idx, {
            svg: clean,
            title: extractSvgTitle(clean, figIdx),
            index: figIdx,
          });
        }
      }
    });
    return map;
  },
);

function isBlockedSvg(blk: ReportBlock, idx: number): boolean {
  return (
    blk.kind === "code" &&
    blk.lang.trim().toLowerCase() === "svg" &&
    !sanitizedSvgByBlock.value.has(idx)
  );
}

function lineCount(code: string): number {
  if (!code) return 0;
  return code.split("\n").length;
}

function isCodeExpanded(idx: number): boolean {
  return expandedCodeBlocks.value.has(idx);
}

function toggleCodeExpanded(idx: number) {
  const next = new Set(expandedCodeBlocks.value);
  if (next.has(idx)) next.delete(idx);
  else next.add(idx);
  expandedCodeBlocks.value = next;
}

function codePreviewExcerpt(code: string): string {
  if (!code) return "";
  const firstLine =
    code
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "";
  return firstLine.length > 52 ? `${firstLine.slice(0, 51)}…` : firstLine;
}

function isWrapped(idx: number): boolean {
  return !unwrappedBlocks.value.has(idx);
}

function toggleWrap(idx: number) {
  const next = new Set(unwrappedBlocks.value);
  if (next.has(idx)) next.delete(idx);
  else next.add(idx);
  unwrappedBlocks.value = next;
}

function toggleSvgSource(idx: number) {
  const next = new Set(showSvgSource.value);
  if (next.has(idx)) next.delete(idx);
  else next.add(idx);
  showSvgSource.value = next;
}

async function onCopyCode(idx: number, code: string) {
  const ok = await copyTextToClipboard(code);
  if (!ok) return;
  copiedBlockKey.value = idx;
  if (copiedTimer) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copiedBlockKey.value = null;
    copiedTimer = null;
  }, 1800);
}
</script>

<template>
  <div class="dsh-markdown" :class="{ 'is-compact': compact }">
    <template v-for="(blk, bIdx) in blocks" :key="bIdx">
      <h1 v-if="blk.kind === 'heading' && blk.level === 1" class="dsh-md-h1">
        <CopilotRichSpans
          :spans="blk.spans"
          :protocols="protocols"
          :project-id="projectId"
          @stage-target="emit('stageTarget', $event)"
        />
      </h1>
      <h2 v-else-if="blk.kind === 'heading' && blk.level === 2" class="dsh-md-h2">
        <CopilotRichSpans
          :spans="blk.spans"
          :protocols="protocols"
          :project-id="projectId"
          @stage-target="emit('stageTarget', $event)"
        />
      </h2>
      <h3 v-else-if="blk.kind === 'heading' && blk.level === 3" class="dsh-md-h3">
        <CopilotRichSpans
          :spans="blk.spans"
          :protocols="protocols"
          :project-id="projectId"
          @stage-target="emit('stageTarget', $event)"
        />
      </h3>
      <h4 v-else-if="blk.kind === 'heading'" class="dsh-md-h4">
        <CopilotRichSpans
          :spans="blk.spans"
          :protocols="protocols"
          :project-id="projectId"
          @stage-target="emit('stageTarget', $event)"
        />
      </h4>

      <p v-else-if="blk.kind === 'paragraph'" class="dsh-md-p">
        <CopilotRichSpans
          :spans="blk.spans"
          :protocols="protocols"
          :project-id="projectId"
          @stage-target="emit('stageTarget', $event)"
        />
      </p>

      <ul v-else-if="blk.kind === 'bullet_list'" class="dsh-md-ul">
        <li v-for="(it, iIdx) in blk.items" :key="iIdx">
          <CopilotRichSpans
            :spans="it"
            :protocols="protocols"
            :project-id="projectId"
            @stage-target="emit('stageTarget', $event)"
          />
        </li>
      </ul>

      <ol v-else-if="blk.kind === 'ordered_list'" class="dsh-md-ol" :start="blk.start">
        <li v-for="(it, iIdx) in blk.items" :key="iIdx">
          <CopilotRichSpans
            :spans="it"
            :protocols="protocols"
            :project-id="projectId"
            @stage-target="emit('stageTarget', $event)"
          />
        </li>
      </ol>

      <ul v-else-if="blk.kind === 'task_list'" class="dsh-md-task-list">
        <li v-for="(item, iIdx) in blk.items" :key="iIdx" :class="{ 'is-checked': item.checked }">
          <span class="dsh-md-checkbox" :class="{ checked: item.checked }" aria-hidden="true">
            <Check v-if="item.checked" :size="10" />
          </span>
          <span class="dsh-md-task-text">
            <CopilotRichSpans
              :spans="item.spans"
              :protocols="protocols"
              :project-id="projectId"
              @stage-target="emit('stageTarget', $event)"
            />
          </span>
        </li>
      </ul>

      <blockquote v-else-if="blk.kind === 'blockquote'" class="dsh-md-quote">
        <CopilotRichSpans
          :spans="blk.spans"
          :protocols="protocols"
          :project-id="projectId"
          @stage-target="emit('stageTarget', $event)"
        />
      </blockquote>

      <!-- Sanitized Inline Scientific SVG Figure -->
      <figure
        v-else-if="blk.kind === 'code' && sanitizedSvgByBlock.has(bIdx)"
        class="dsh-svg-figure"
        data-testid="copilot-svg-figure"
      >
        <figcaption class="dsh-svg-figure-bar">
          <span class="dsh-svg-figure-title">
            {{ sanitizedSvgByBlock.get(bIdx)!.title }}
          </span>
          <div class="dsh-svg-figure-actions">
            <button
              v-if="canSaveAssets"
              type="button"
              class="dsh-code-btn is-save"
              title="Upload sanitized SVG and save to Analysis Report"
              data-testid="copilot-svg-save-btn"
              @click="emit('saveFigure', sanitizedSvgByBlock.get(bIdx)!)"
            >
              <BookmarkPlus :size="12" />
              <span>Save to Analysis</span>
            </button>
            <button
              type="button"
              class="dsh-code-btn"
              :class="{ 'is-active': showSvgSource.has(bIdx) }"
              :title="showSvgSource.has(bIdx) ? 'Show rendered chart' : 'Inspect sanitized SVG markup'"
              @click="toggleSvgSource(bIdx)"
            >
              <Code2 :size="12" />
              <span>{{ showSvgSource.has(bIdx) ? "Chart" : "SVG" }}</span>
            </button>
            <button
              type="button"
              class="dsh-code-btn"
              :class="{ 'is-copied': copiedBlockKey === bIdx }"
              title="Copy sanitized SVG markup"
              @click="onCopyCode(bIdx, sanitizedSvgByBlock.get(bIdx)!.svg)"
            >
              <Check v-if="copiedBlockKey === bIdx" :size="12" />
              <Copy v-else :size="12" />
              <span>{{ copiedBlockKey === bIdx ? "Copied" : "Copy" }}</span>
            </button>
          </div>
        </figcaption>
        <pre v-if="showSvgSource.has(bIdx)" class="dsh-code-pre"><code>{{ sanitizedSvgByBlock.get(bIdx)!.svg }}</code></pre>
        <!-- Safe: passed through Fail-Closed DOMParser allowlist sanitizer -->
        <div
          v-else
          class="dsh-svg-canvas"
          data-testid="copilot-svg-canvas"
          v-html="sanitizedSvgByBlock.get(bIdx)!.svg"
        />
      </figure>

      <!-- Collapsible CodeBlock (collapsed by default to keep scientific prose clean) -->
      <div
        v-else-if="blk.kind === 'code'"
        class="dsh-code-block"
        :class="{ 'is-collapsed': !isCodeExpanded(bIdx), 'is-expanded': isCodeExpanded(bIdx) }"
        :data-wrap="isWrapped(bIdx) ? 'true' : 'false'"
        data-testid="copilot-code-block"
      >
        <div class="dsh-code-banner-wrap">
          <div class="dsh-code-banner">
            <button
              type="button"
              class="dsh-code-toggle-btn"
              :aria-expanded="isCodeExpanded(bIdx)"
              data-testid="copilot-toggle-code-btn"
              @click="toggleCodeExpanded(bIdx)"
            >
              <ChevronRight
                :size="13"
                class="dsh-code-chevron"
                :class="{ 'is-open': isCodeExpanded(bIdx) }"
              />
              <span class="dsh-code-lang">{{ blk.lang || "text" }}</span>
              <span v-if="isBlockedSvg(blk, bIdx)" class="dsh-svg-blocked-badge" data-testid="copilot-svg-blocked">
                SVG blocked by security sanitizer
              </span>
              <span v-else class="dsh-code-lines">{{ lineCount(blk.code) }} lines</span>
              <span
                v-if="!isCodeExpanded(bIdx) && codePreviewExcerpt(blk.code)"
                class="dsh-code-excerpt"
              >
                {{ codePreviewExcerpt(blk.code) }}
              </span>
            </button>
            <div class="dsh-code-actions">
              <button
                type="button"
                class="dsh-code-btn"
                @click="toggleCodeExpanded(bIdx)"
              >
                <span>{{ isCodeExpanded(bIdx) ? "Hide" : "Show" }}</span>
              </button>
              <button
                v-if="isCodeExpanded(bIdx)"
                type="button"
                class="dsh-code-btn"
                :class="{ 'is-active': !isWrapped(bIdx) }"
                :title="isWrapped(bIdx) ? 'Switch to horizontal scroll' : 'Enable line wrap'"
                @click="toggleWrap(bIdx)"
              >
                <WrapText :size="12" />
              </button>
              <button
                type="button"
                class="dsh-code-btn"
                :class="{ 'is-copied': copiedBlockKey === bIdx }"
                :title="copiedBlockKey === bIdx ? 'Copied' : 'Copy code'"
                data-testid="copilot-copy-code-btn"
                @click="onCopyCode(bIdx, blk.code)"
              >
                <Check v-if="copiedBlockKey === bIdx" :size="12" />
                <Copy v-else :size="12" />
                <span>{{ copiedBlockKey === bIdx ? "Copied" : "Copy" }}</span>
              </button>
            </div>
          </div>
        </div>
        <pre v-if="isCodeExpanded(bIdx)" class="dsh-code-pre"><code>{{ blk.code }}</code></pre>
      </div>

      <!-- DSH-inspired horizontal-hairline GFM Table -->
      <div
        v-else-if="blk.kind === 'table'"
        class="dsh-md-table-wrap"
        :class="{ 'is-fill': blk.headers.length <= 3 }"
      >
        <table class="dsh-md-table">
          <thead>
            <tr>
              <th v-for="(h, hIdx) in blk.headers" :key="hIdx">
                <CopilotRichSpans
                  :spans="h"
                  :protocols="protocols"
                  :project-id="projectId"
                  @stage-target="emit('stageTarget', $event)"
                />
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, rIdx) in blk.rows" :key="rIdx">
              <td v-for="(c, cIdx) in r" :key="cIdx">
                <CopilotRichSpans
                  :spans="c"
                  :protocols="protocols"
                  :project-id="projectId"
                  @stage-target="emit('stageTarget', $event)"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <hr v-else-if="blk.kind === 'hr'" class="dsh-md-hr" />
    </template>
  </div>
</template>
