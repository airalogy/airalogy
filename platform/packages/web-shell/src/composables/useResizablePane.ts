import { computed, onBeforeUnmount, onMounted, ref } from "vue";

export interface ResizablePaneOptions {
  /** LocalStorage key suffix (`airalogy.pane.<storageKey>`). */
  storageKey: string;
  /** Default width in pixels (also used on double-click reset). */
  defaultWidth: number;
  /** Minimum allowed width in pixels. */
  minWidth: number;
  /** Maximum allowed width in pixels (or viewport-aware getter). */
  maxWidth: number | (() => number);
  /**
   * Which edge the drag handle sits on:
   * - `"right"`: dragging right increases width (left-docked sidebars/rails)
   * - `"left"`: dragging left increases width (right-docked panels/drawers)
   */
  direction?: "right" | "left";
}

function readStoredWidth(key: string): number | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem(`airalogy.pane.${key}`);
    if (!raw) return null;
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
  } catch {
    return null;
  }
}

function writeStoredWidth(key: string, value: number | null): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    if (value === null) {
      window.localStorage.removeItem(`airalogy.pane.${key}`);
    } else {
      window.localStorage.setItem(`airalogy.pane.${key}`, String(Math.round(value)));
    }
  } catch {
    // ignore storage quota / private mode failures
  }
}

export function useResizablePane(options: ResizablePaneOptions) {
  const direction = options.direction ?? "right";

  function resolveMaxWidth(): number {
    const raw = typeof options.maxWidth === "function" ? options.maxWidth() : options.maxWidth;
    return Math.max(options.minWidth, Math.round(raw));
  }

  function clampWidth(next: number): number {
    return Math.max(options.minWidth, Math.min(resolveMaxWidth(), Math.round(next)));
  }

  const stored = readStoredWidth(options.storageKey);
  const width = ref<number>(clampWidth(stored ?? options.defaultWidth));
  const dragging = ref(false);
  const maxWidthValue = computed(() => resolveMaxWidth());

  let startX = 0;
  let startWidth = 0;

  function endDrag() {
    if (!dragging.value) return;
    dragging.value = false;
    if (typeof document !== "undefined") {
      document.documentElement.classList.remove("is-pane-resizing");
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
    }
    writeStoredWidth(options.storageKey, width.value);
  }

  function onPointerMove(ev: PointerEvent) {
    if (!dragging.value) return;
    const delta = ev.clientX - startX;
    const signedDelta = direction === "right" ? delta : -delta;
    width.value = clampWidth(startWidth + signedDelta);
  }

  function onPointerDown(ev: PointerEvent) {
    if (ev.button !== 0) return;
    ev.preventDefault();
    startX = ev.clientX;
    startWidth = width.value;
    dragging.value = true;
    if (typeof document !== "undefined") {
      document.documentElement.classList.add("is-pane-resizing");
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", endDrag);
      window.addEventListener("pointercancel", endDrag);
    }
  }

  function reset() {
    width.value = clampWidth(options.defaultWidth);
    writeStoredWidth(options.storageKey, null);
  }

  function onKeydown(ev: KeyboardEvent) {
    const step = ev.shiftKey ? 32 : 16;
    const growKey = direction === "right" ? "ArrowRight" : "ArrowLeft";
    const shrinkKey = direction === "right" ? "ArrowLeft" : "ArrowRight";
    if (ev.key === growKey) {
      ev.preventDefault();
      width.value = clampWidth(width.value + step);
      writeStoredWidth(options.storageKey, width.value);
    } else if (ev.key === shrinkKey) {
      ev.preventDefault();
      width.value = clampWidth(width.value - step);
      writeStoredWidth(options.storageKey, width.value);
    } else if (ev.key === "Home") {
      ev.preventDefault();
      width.value = options.minWidth;
      writeStoredWidth(options.storageKey, width.value);
    } else if (ev.key === "End") {
      ev.preventDefault();
      width.value = resolveMaxWidth();
      writeStoredWidth(options.storageKey, width.value);
    } else if (ev.key === "Enter" || ev.key === "0") {
      ev.preventDefault();
      reset();
    }
  }

  function onWindowResize() {
    width.value = clampWidth(width.value);
  }

  onMounted(() => {
    if (typeof window !== "undefined") {
      window.addEventListener("resize", onWindowResize);
    }
  });

  onBeforeUnmount(() => {
    endDrag();
    if (typeof window !== "undefined") {
      window.removeEventListener("resize", onWindowResize);
    }
  });

  return {
    width,
    dragging,
    minWidth: options.minWidth,
    maxWidth: maxWidthValue,
    onPointerDown,
    onKeydown,
    reset,
    clampWidth,
  };
}
