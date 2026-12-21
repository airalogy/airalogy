/**
 * Centralized Airalogy 2.0 Motion System tokens & physics helpers.
 * Never linear: every animation uses expressive ease-out deceleration or physical springs.
 */

export const EASE_OUT_EXPO = [0.22, 1, 0.36, 1] as const;
export const EASE_OUT_QUINT = [0.23, 1, 0.32, 1] as const;
export const EASE_IN_OUT = [0.4, 0, 0.2, 1] as const;

export const SPRING_SNAPPY = {
  type: "spring" as const,
  stiffness: 460,
  damping: 32,
  mass: 0.88,
};

export const SPRING_BOUNCE = {
  type: "spring" as const,
  stiffness: 350,
  damping: 23,
  mass: 0.92,
};

export const SPRING_GENTLE = {
  type: "spring" as const,
  stiffness: 260,
  damping: 28,
  mass: 1,
};

export interface PointOrigin {
  x: number;
  y: number;
}

export function staggerDelay(index: number, stepSeconds = 0.045, maxSeconds = 0.36): number {
  return Math.min(index * stepSeconds, maxSeconds);
}

/**
 * Capture the viewport center of a clicked trigger element so modals/popovers
 * can scale directly out of the button the user pressed (#7 Origin Scale).
 */
export function captureClickOrigin(event?: Event | null): PointOrigin | null {
  if (!event) return null;
  const target = (event.currentTarget ?? event.target) as HTMLElement | null;
  if (target && typeof target.getBoundingClientRect === "function") {
    const rect = target.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      return {
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
      };
    }
  }
  if ("clientX" in event && "clientY" in event) {
    const me = event as MouseEvent;
    if (me.clientX || me.clientY) {
      return { x: me.clientX, y: me.clientY };
    }
  }
  return null;
}
