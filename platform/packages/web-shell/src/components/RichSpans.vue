<script setup lang="ts">
import { reactive } from "vue";
import type { InlineTextSpan } from "../utils/aimdNotebook.js";

defineProps<{ spans: InlineTextSpan[] }>();

const failedImages = reactive<Record<string, boolean>>({});
</script>

<template>
  <template v-for="(sp, idx) in spans" :key="idx">
    <strong v-if="sp.kind === 'bold'">{{ sp.text }}</strong>
    <code v-else-if="sp.kind === 'code'" class="eln-inline-code">{{ sp.text }}</code>
    <code v-else-if="sp.kind === 'bold_code'" class="eln-inline-code"><strong>{{ sp.text }}</strong></code>
    <em v-else-if="sp.kind === 'italic'">{{ sp.text }}</em>
    <del v-else-if="sp.kind === 'strike'">{{ sp.text }}</del>
    <span v-else-if="sp.kind === 'image' && sp.src" class="eln-md-figure">
      <span v-if="failedImages[sp.src]" class="eln-md-img-fallback">
        <span>Image preview unavailable{{ sp.text ? `: ${sp.text}` : "" }}</span>
        <code class="mono muted" style="font-size: 11px">{{ sp.src }}</code>
      </span>
      <template v-else>
        <img
          :src="sp.src"
          :alt="sp.text || 'Embedded figure'"
          class="eln-md-img"
          loading="lazy"
          @error="failedImages[sp.src!] = true"
        />
        <span v-if="sp.text" class="eln-md-caption">{{ sp.text }}</span>
      </template>
    </span>
    <a
      v-else-if="sp.kind === 'link' && sp.href"
      :href="sp.href"
      class="eln-inline-link"
      :target="/^https?:/i.test(sp.href) ? '_blank' : undefined"
      :rel="/^https?:/i.test(sp.href) ? 'noopener noreferrer' : undefined"
    >{{ sp.text }}</a>
    <template v-else>{{ sp.text }}</template>
  </template>
</template>
