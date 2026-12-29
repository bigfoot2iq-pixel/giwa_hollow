/**
 * Slows background polling in a tab that is visible but not being used (a
 * second monitor, a page left open), and catches up as soon as it is touched.
 * Hidden tabs are React Query's job: it does not poll them at all.
 *
 * Pure apart from the injected clock, so the node test runner can load it.
 */

/** No pointer, key or scroll for this long: nobody is reading the numbers. */
export const IDLE_AFTER_MS = 2 * 60_000;
/** Idle tabs poll this many times less often. */
export const IDLE_SLOWDOWN = 4;

export function createIdleTracker(now: () => number = Date.now) {
  let lastInput = now();
  const listeners = new Set<() => void>();
  const isIdle = () => listeners.size > 0 && now() - lastInput > IDLE_AFTER_MS;
  return {
    /** Always false while nothing would refresh the page on return. */
    isIdle,
    /** Any sign of the visitor. Called on every scroll event, so keep it cheap. */
    input() {
      const wasIdle = isIdle();
      lastInput = now();
      if (wasIdle) for (const listener of listeners) listener();
    },
    /** `listener` runs when an idle visitor returns. */
    onWake(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** A poll interval in ms, stretched while idle. */
    interval: (ms: number) => (isIdle() ? ms * IDLE_SLOWDOWN : ms),
  };
}

export const idle = createIdleTracker();

if (typeof window !== "undefined") {
  const options = { passive: true, capture: true } as const;
  for (const type of ["pointermove", "pointerdown", "keydown", "scroll", "touchstart", "focus"]) {
    window.addEventListener(type, idle.input, options);
  }
}
