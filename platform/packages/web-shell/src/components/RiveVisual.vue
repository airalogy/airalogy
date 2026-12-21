<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

export type RiveVisualState = "standby" | "running" | "pass" | "fail" | "stale" | "computed";
export type RiveVisualVariant = "status" | "empty-protocols" | "empty-results" | "empty-records";

const props = withDefaults(
  defineProps<{
    variant?: RiveVisualVariant;
    state?: RiveVisualState;
    /** Optional path to a `.riv` asset (e.g. `/rive/assay-status.riv`). Falls back seamlessly to the procedural state visual if absent. */
    src?: string;
    stateMachine?: string;
    size?: number;
    label?: string;
    sublabel?: string;
  }>(),
  {
    variant: "status",
    state: "standby",
    stateMachine: "State Machine 1",
    size: 40,
  },
);

const canvasEl = ref<HTMLCanvasElement | null>(null);
const riveLoaded = ref(false);
const riveRuntimeReady = ref(false);
let riveInstance: { cleanup: () => void; stateMachineInputs: (name: string) => Array<{ name: string; value: number | boolean }> } | null =
  null;

const STATE_CODE: Record<RiveVisualState, number> = {
  standby: 0,
  running: 1,
  pass: 2,
  fail: 3,
  stale: 4,
  computed: 5,
};

const statusLabel = computed(() => {
  if (props.label) return props.label;
  switch (props.state) {
    case "running":
      return "Analyzing…";
    case "pass":
      return "QC Passed";
    case "fail":
      return "Needs Attention";
    case "stale":
      return "Re-run Needed";
    case "computed":
      return "Outputs Ready";
    default:
      return "Ready for Input";
  }
});

function syncRiveInputs() {
  if (!riveInstance || !riveLoaded.value) return;
  try {
    const inputs = riveInstance.stateMachineInputs(props.stateMachine);
    for (const inp of inputs ?? []) {
      const k = inp.name.toLowerCase();
      if (k === "status" || k === "state") inp.value = STATE_CODE[props.state];
      else if (k === "running" || k === "loading") inp.value = props.state === "running";
      else if (k === "pass" || k === "success") inp.value = props.state === "pass";
      else if (k === "fail" || k === "error") inp.value = props.state === "fail";
    }
  } catch {
    // ignore mismatched custom .riv state machine input names
  }
}

const localRiveAssets = import.meta.glob<string>("../assets/rive/*.riv", {
  query: "?url",
  import: "default",
  eager: true,
});

const resolvedRiveSrc = computed(() => {
  if (!props.src) return "";
  if (props.src.startsWith("http://") || props.src.startsWith("https://") || props.src.startsWith("data:")) {
    return props.src;
  }
  const key = `../assets/rive/${props.src.replace(/^\/?(rive\/)?/, "")}`;
  return localRiveAssets[key] ?? "";
});

async function mountRiveAsset() {
  const assetUrl = resolvedRiveSrc.value;
  if (!assetUrl || !canvasEl.value || typeof window === "undefined") return;
  try {
    const [{ Rive, Layout, Fit, Alignment, RuntimeLoader }, wasmMod] = await Promise.all([
      import("@rive-app/canvas"),
      import("@rive-app/canvas/rive.wasm?url"),
    ]);
    RuntimeLoader.setWasmUrl(wasmMod.default);
    riveRuntimeReady.value = true;

    riveInstance?.cleanup();
    riveInstance = new Rive({
      src: assetUrl,
      canvas: canvasEl.value,
      stateMachines: props.stateMachine,
      autoplay: true,
      layout: new Layout({ fit: Fit.Contain, alignment: Alignment.Center }),
      onLoad: () => {
        riveLoaded.value = true;
        syncRiveInputs();
      },
    }) as unknown as typeof riveInstance;
  } catch {
    riveLoaded.value = false;
  }
}

watch(() => props.state, syncRiveInputs);

onMounted(() => {
  void mountRiveAsset();
});

onBeforeUnmount(() => {
  riveInstance?.cleanup();
  riveInstance = null;
});
</script>

<template>
  <!-- Compact Braun Instrument State-Machine Indicator -->
  <div
    v-if="variant === 'status'"
    class="rive-status-widget"
    :class="`is-${state}`"
    :data-rive-loaded="riveLoaded ? 'true' : 'false'"
    :data-rive-state="state"
    data-testid="rive-status-indicator"
  >
    <div class="rive-dial-frame" :style="{ width: `${size}px`, height: `${size}px` }">
      <canvas
        v-if="resolvedRiveSrc"
        ref="canvasEl"
        class="rive-canvas"
        :class="{ 'is-active': riveLoaded }"
        :width="size * 2"
        :height="size * 2"
      />
      <svg
        v-if="!riveLoaded"
        viewBox="0 0 40 40"
        class="rive-svg-dial"
        aria-hidden="true"
      >
        <circle cx="20" cy="20" r="16" class="rive-ring-track" />
        <circle
          cx="20"
          cy="20"
          r="16"
          class="rive-ring-arc"
          :class="`is-${state}`"
        />
        <g v-if="state === 'pass'" class="rive-glyph-check">
          <path d="M13.5 20.5 L18 25 L27 15.5" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
        </g>
        <g v-else-if="state === 'fail'" class="rive-glyph-fail">
          <path d="M15 15 L25 25 M25 15 L15 25" fill="none" stroke-width="2.4" stroke-linecap="round" />
        </g>
        <g v-else-if="state === 'running'" class="rive-glyph-running">
          <circle cx="20" cy="20" r="4.2" />
        </g>
        <g v-else-if="state === 'stale'" class="rive-glyph-stale">
          <path d="M20 13.5 V21 M20 25.5 V26" fill="none" stroke-width="2.4" stroke-linecap="round" />
        </g>
        <g v-else-if="state === 'computed'" class="rive-glyph-computed">
          <circle cx="20" cy="20" r="6.2" fill="none" stroke="currentColor" stroke-width="2" />
          <circle cx="20" cy="20" r="2.4" fill="currentColor" />
        </g>
        <circle v-else cx="20" cy="20" r="3.6" class="rive-glyph-standby" />
      </svg>
    </div>
    <div class="rive-status-copy">
      <div class="rive-status-title">{{ statusLabel }}</div>
      <div class="rive-status-sub">
        {{
          sublabel ||
          (state === "running"
            ? "Computing live assay outputs"
            : state === "pass"
              ? "All criteria verified"
              : state === "fail"
                ? "Outside acceptance range"
                : state === "stale"
                  ? "Inputs changed since last run"
                  : state === "computed"
                    ? "Deterministic outputs computed"
                    : "Enter values to evaluate")
        }}
      </div>
    </div>
  </div>

  <!-- Guided Visual Empty-State Flow (Rive-enabled + Interactive Braun SVG Workflow) -->
  <div
    v-else
    class="rive-empty-stage"
    :data-rive-loaded="riveLoaded ? 'true' : 'false'"
    :data-rive-variant="variant"
  >
    <canvas
      v-if="resolvedRiveSrc"
      ref="canvasEl"
      class="rive-canvas rive-empty-canvas"
      :class="{ 'is-active': riveLoaded }"
      width="440"
      height="160"
    />
    <svg
      v-if="!riveLoaded"
      viewBox="0 0 320 92"
      class="rive-empty-svg"
      aria-hidden="true"
    >
      <!-- Step 1: Guide -->
      <g class="rive-flow-node" :class="{ 'is-focus': variant === 'empty-protocols' }">
        <rect x="16" y="18" width="76" height="54" rx="9" />
        <line x1="28" y1="34" x2="72" y2="34" class="rive-line-strong" />
        <line x1="28" y1="45" x2="64" y2="45" class="rive-line-soft" />
        <line x1="28" y1="55" x2="54" y2="55" class="rive-line-soft" />
        <text x="54" y="85" text-anchor="middle" class="rive-flow-caption">1. Guide</text>
      </g>
      <path d="M98 45 H118" class="rive-flow-arrow" />
      <path d="M114 41 L119 45 L114 49" class="rive-flow-arrow" />

      <!-- Step 2: Run -->
      <g class="rive-flow-node" :class="{ 'is-focus': variant === 'empty-results' || variant === 'empty-records' }">
        <rect x="122" y="18" width="76" height="54" rx="9" />
        <circle cx="144" cy="45" r="10" class="rive-node-dial" />
        <path d="M144 39 V45 L148 47" class="rive-line-accent" />
        <line x1="160" y1="40" x2="186" y2="40" class="rive-line-strong" />
        <line x1="160" y1="50" x2="180" y2="50" class="rive-line-soft" />
        <text x="160" y="85" text-anchor="middle" class="rive-flow-caption">2. Run</text>
      </g>
      <path d="M204 45 H224" class="rive-flow-arrow" />
      <path d="M220 41 L225 45 L220 49" class="rive-flow-arrow" />

      <!-- Step 3: Verified Result -->
      <g class="rive-flow-node is-verified">
        <rect x="228" y="18" width="76" height="54" rx="9" />
        <circle cx="266" cy="45" r="12" class="rive-verified-circle" />
        <path d="M260.5 45.2 L264.5 49 L272 41.2" class="rive-verified-check" />
        <text x="266" y="85" text-anchor="middle" class="rive-flow-caption">3. Result</text>
      </g>
    </svg>
  </div>
</template>
