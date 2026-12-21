// Respect inner scrollers (including Shadow DOM plugin surfaces) until their
// boundary. Cross-window elements deliberately aren't tested with instanceof.
function scrollsHere(path: EventTarget[], delta: number) {
  for (const target of path) {
    const el = target as HTMLElement;
    if (el.nodeType !== 1) continue;
    if (el.scrollHeight <= el.clientHeight + 1) continue;
    const { overflowY } = el.ownerDocument.defaultView!.getComputedStyle(el);
    if (!/auto|scroll/.test(overflowY) && el !== el.ownerDocument.scrollingElement) continue;
    if (delta < 0 ? el.scrollTop > 1 : el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
  }
  return false;
}

// A mouse notch or trackpad gesture moves one window. Ignore momentum after a
// step, but let a deliberate reversal immediately retrace the previous step.
export function timeWheel(step: (direction: -1 | 1) => void) {
  let distance = 0,
    lastEvent = -Infinity,
    lastStep = -Infinity,
    direction = 0;
  return (event: WheelEvent) => {
    if (
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.defaultPrevented ||
      !event.deltaY ||
      Math.abs(event.deltaX) >= Math.abs(event.deltaY)
    )
      return;
    const next = event.deltaY < 0 ? -1 : 1;
    const now = performance.now();
    const path = event.composedPath();
    if (
      path.some((node) =>
        (node as Element).matches?.("input,textarea,select,dialog,[contenteditable=true],[role=dialog],[popover]"),
      )
    )
      return;
    if (!event.altKey && now - lastStep > 750 && scrollsHere(path, next)) return;
    if (event.cancelable) event.preventDefault();
    const reversed = direction !== next;
    const idle = now - lastEvent > 150;
    if (idle || reversed) distance = 0;
    lastEvent = now;
    direction = next;
    if (!reversed && !idle && now - lastStep < 350) return;
    distance += Math.abs(event.deltaY) * (event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? 600 : 1);
    if (distance < 42) return;
    distance = 0;
    lastStep = now;
    step(next);
  };
}
