import { onBeforeUnmount, ref, watch, type Ref } from "vue";
import { invokeCommand } from "../../api.js";
import type { ResearchTools } from "./types.js";

// Split on natural pauses when possible, and never split a surrogate pair.
export function spokenParts(markdown: string): string[] {
  let text = markdown
    .replace(/^`{3,}[^\n]*\n[\s\S]*?^`{3,}\s*$/gm, "")
    .replace(/!?\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, "")
    .trim();
  const parts: string[] = [];
  while (text.length > 1000) {
    const first = text.slice(0, 1000);
    const at = Math.max(...["\n", "。", "！", "？", ". ", "! ", "? "].map((s) => first.lastIndexOf(s)));
    const end = at > 400 ? at + 1 : /[\uD800-\uDBFF]$/.test(first) ? 999 : 1000;
    parts.push(text.slice(0, end));
    text = text.slice(end).trimStart();
  }
  if (text) parts.push(text);
  return parts;
}

export function useReplySpeech(tools: Ref<ResearchTools | null | undefined>, orgId: () => string, scope: Ref<string>) {
  const readingId = ref("");
  const waiting = ref(false);
  const speechError = ref<{ id: string; message: string }>();
  let player: HTMLAudioElement | undefined;
  let generation = 0;
  let cachedId = "";
  let cachedText = "";
  const cache = new Map<number, string>();

  function stopReading() {
    generation++;
    if (player) {
      player.onended = player.onerror = null;
      player.pause();
      player.removeAttribute("src");
      player = undefined;
    }
    readingId.value = "";
    waiting.value = false;
    speechError.value = undefined;
  }
  function reset() {
    stopReading();
    for (const url of cache.values()) URL.revokeObjectURL(url);
    cache.clear();
    cachedText = cachedId = "";
  }
  watch(scope, reset, { flush: "sync" });
  onBeforeUnmount(reset);

  function toggleReading(id: string, text: string) {
    if (readingId.value === id) return stopReading();
    if (cachedId !== id || cachedText !== text) reset();
    else stopReading();
    const operation = tools.value?.operation;
    if (!operation) return;
    cachedId = readingId.value = id;
    cachedText = text;
    const turn = generation;
    const parts = spokenParts(text);
    function fail(message: string) {
      if (generation !== turn) return;
      stopReading();
      speechError.value = { id, message };
    }
    if (!parts.length) return fail("No prose to read in this reply.");
    async function play(index: number) {
      if (generation !== turn) return;
      const part = parts[index];
      if (!part) return stopReading();
      waiting.value = true;
      try {
        let url = cache.get(index);
        if (!url) {
          const result = await invokeCommand<{ audio_base64: string }>(operation!, {
            lab_id: orgId(), action: "tts", text: part,
          });
          if (generation !== turn) return;
          const bytes = Uint8Array.from(atob(result.result?.audio_base64 || ""), c => c.charCodeAt(0));
          if (!bytes.length) throw new Error();
          url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
          cache.set(index, url);
        }
        player ??= new Audio();
        player.src = url;
        player.onended = () => void play(index + 1);
        player.onerror = () => fail("Couldn’t play this reply. Try again.");
        await player.play();
        if (generation === turn) waiting.value = false;
      } catch {
        fail("Couldn’t read this reply. Press the speaker to retry.");
      }
    }
    void play(0);
  }
  return { readingId, waiting, speechError, toggleReading, stopReading };
}
