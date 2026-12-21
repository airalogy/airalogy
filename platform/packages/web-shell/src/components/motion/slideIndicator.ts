import type { ObjectDirective } from "vue";

// Only the tabs and sidebar share positions across elements. Keep each indicator
// scoped to a single Vue update so unrelated panels never animate into each other.
const previous = new Map<string, DOMRect>();
export const vSlideIndicator: ObjectDirective<HTMLElement, string> = {
  beforeUnmount(el, { value }) {
    const rect = el.getBoundingClientRect();
    previous.set(value, rect);
    queueMicrotask(() => {
      if (previous.get(value) === rect) previous.delete(value);
    });
  },
  mounted(el, { value }) {
    const rect = previous.get(value);
    previous.delete(value);
    if (!rect?.width || !el.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const next = el.getBoundingClientRect();
    if (!next.width || !next.height) return;
    const dx = rect.left - next.left + (rect.width - next.width) / 2;
    const dy = rect.top - next.top + (rect.height - next.height) / 2;
    el.animate(
      [
        {
          transform: `translate(${dx}px,${dy}px) scale(${rect.width / next.width},${rect.height / next.height})`,
        },
        { transform: "none" },
      ],
      { duration: 260, easing: "cubic-bezier(.22,1,.36,1)" },
    );
  },
};
