import type { ObjectDirective } from "vue";
import { mountFloatingPopover } from "@airalogy/plugin-sdk-web";

type MenuOptions = { width: number; align?: "left" | "right" };
const cleanup = new WeakMap<HTMLElement, () => void>();

/** Keep menus in their Vue subtree but outside the dock's clipping boundary. */
export const vCopilotPopover: ObjectDirective<HTMLElement, MenuOptions> = {
  mounted(menu, { value: { width, align } }) {
    const host = menu.parentElement!;
    const stage = host.closest(".dsh-stage");
    // Align to the dock edges rather than an individual icon in the middle of the row.
    const docked = stage?.classList.contains("is-docked");
    const anchor = docked
      ? host.closest<HTMLElement>(".copilot-topbar-right, .dsh-composer-card") ?? host
      : host;
    const handle = mountFloatingPopover(anchor, menu, {
      host, minWidth: width, maxWidth: docked ? Math.min(width, 296) : width, align,
    });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(handle.reposition);
    if (stage) observer?.observe(stage);

    // Rich menus keep native buttons so Tab still reaches actions such as Back and Delete.
    const onKeydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const source = event.target as HTMLElement;
      const rows = Array.from(menu.querySelectorAll<HTMLButtonElement>(
        "button:is(.dsh-upward-option, .dsh-model-row, .thread-menu-title, .driver-menu-option, .dsh-plus-row):enabled",
      ));
      const current = rows.findIndex((row) => row === source);
      if (!rows.length || (current < 0 && !source.matches("input[type=text]"))) return;
      const down = event.key === "ArrowDown";
      const index = current < 0 ? (down ? 0 : rows.length - 1) : (current + (down ? 1 : -1) + rows.length) % rows.length;
      event.preventDefault();
      event.stopPropagation();
      rows[index]?.focus({ preventScroll: true });
      rows[index]?.scrollIntoView?.({ block: "nearest" });
    };
    menu.addEventListener("keydown", onKeydown);
    menu.querySelector(".dsh-model-row.active, .driver-menu-option.active, .thread-menu-row.active")?.scrollIntoView?.({ block: "nearest" });
    cleanup.set(menu, () => {
      menu.removeEventListener("keydown", onKeydown);
      observer?.disconnect();
      handle.close();
    });
  },
  beforeUnmount(menu) {
    if (menu.contains(menu.ownerDocument.activeElement) && menu.previousElementSibling instanceof HTMLButtonElement) {
      menu.previousElementSibling.focus({ preventScroll: true });
    }
    cleanup.get(menu)?.();
    cleanup.delete(menu);
  },
};
