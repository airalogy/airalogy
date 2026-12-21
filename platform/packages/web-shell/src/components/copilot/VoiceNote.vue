<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { Loader2, Mic, Square } from "@lucide/vue";
import { invokeCommand } from "../../api.js";

const props = defineProps<{ operation: string; orgId: string; rate: string }>();

const emit = defineEmits<{
  transcript: [text: string];
  busy: [busy: boolean];
  status: [message: string];
  error: [message: string];
}>();
const available = typeof MediaRecorder !== "undefined" && typeof AudioContext !== "undefined" &&
  typeof navigator.mediaDevices?.getUserMedia === "function";
const phase = ref<"idle" | "starting" | "recording" | "transcribing">("idle");
const seconds = ref(0);
let recorder: MediaRecorder | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
let disposed = false;

// Browsers record different containers. Decode locally, then export mono PCM16
// at 16 kHz. The optional dictation stays out of project attachments.
function wav(buffer: AudioBuffer): File {
  const samples = buffer.getChannelData(0);
  const length = Math.min(samples.length, buffer.sampleRate * 120);
  const bytes = new ArrayBuffer(44 + length * 2);
  const data = new DataView(bytes);
  const tag = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) data.setUint8(offset + i, value.charCodeAt(i));
  };
  tag(0, "RIFF");
  data.setUint32(4, bytes.byteLength - 8, true);
  tag(8, "WAVEfmt ");
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, buffer.sampleRate, true);
  data.setUint32(28, buffer.sampleRate * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  tag(36, "data");
  data.setUint32(40, bytes.byteLength - 44, true);
  for (let i = 0; i < length; i++) {
    data.setInt16(44 + i * 2, Math.min(1, Math.max(-1, samples[i]!)) * 32767, true);
  }
  return new File([bytes], "Voice note.wav", { type: "audio/wav" });
}

let take = 0;
function stop() {
  clearInterval(timer);
  if (recorder && recorder.state !== "inactive") recorder.stop();
  recorder?.stream.getTracks().forEach((track) => track.stop());
}
function finish() {
  phase.value = "idle";
  emit("busy", false);
  emit("status", "");
}
function cancel() {
  ++take;
  stop();
  finish();
}
defineExpose({ cancel });

async function transcribe(parts: Blob[], id: number) {
  if (disposed || id !== take) return;
  stop();
  phase.value = "transcribing";
  emit("status", "Transcribing…");
  let context: AudioContext | undefined;
  try {
    context = new AudioContext({ sampleRate: 16000 });
    const audio = await context.decodeAudioData(await new Blob(parts).arrayBuffer());
    const encoded = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error());
      reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
      reader.readAsDataURL(wav(audio));
    });
    if (disposed || id !== take) return;
    const response = await invokeCommand<{ text: string }>(props.operation, {
      lab_id: props.orgId, action: "asr", extension: "wav", file_base64: encoded,
    });
    if (disposed || id !== take) return;
    const text = response.result?.text?.trim();
    if (text) emit("transcript", text);
    else emit("error", "No speech detected. Try speaking closer to the microphone.");
  } catch {
    if (!disposed && id === take) emit("error", "Couldn’t transcribe. Your draft is unchanged. Try again or type instead.");
  } finally {
    void context?.close();
    if (!disposed && id === take) finish();
  }
}

async function start() {
  if (!available) return emit("error", "Microphone unavailable. Try a browser with microphone access.");
  phase.value = "starting";
  const id = ++take;
  emit("busy", true);
  emit("status", "Waiting for microphone…");
  let stream: MediaStream | undefined;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
    if (disposed || id !== take) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const parts: Blob[] = [];
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = ({ data }) => parts.push(data);
    recorder.onstop = () => void transcribe(parts, id);
    recorder.onerror = () => {
      if (disposed || id !== take) return;
      cancel();
      if (!disposed) emit("error", "Recording interrupted. Check microphone access and try again.");
    };
    recorder.start();
    phase.value = "recording";
    seconds.value = 0;
    emit("status", "Listening · 0:00");
    timer = setInterval(() => {
      const n = ++seconds.value;
      emit("status", "Listening · " + Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0"));
      if (n >= 120) stop();
    }, 1000);
  } catch {
    stream?.getTracks().forEach((track) => track.stop());
    if (!disposed && id === take) {
      finish();
      emit("error", "Allow microphone access in your browser to dictate.");
    }
  }
}

onBeforeUnmount(() => { disposed = true; stop(); });
</script>

<template>
  <button type="button" class="dsh-tool-circle-btn dsh-mic" data-testid="copilot-mic"
    :aria-label="phase === 'recording' ? 'Stop and transcribe' : 'Dictate message'"
    :aria-pressed="phase === 'recording'"
    :title="phase === 'recording' ? 'Stop and transcribe' : 'Dictate message · ' + rate"
    :disabled="phase === 'starting' || phase === 'transcribing'"
    @click="phase === 'recording' ? stop() : start()">
    <Square v-if="phase === 'recording'" :size="12" fill="currentColor" />
    <Mic v-else-if="phase === 'idle'" :size="16" />
    <Loader2 v-else :size="15" class="copilot-spin" />
  </button>
</template>
