"use client";

import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";

/**
 * How long one row stays alone before the next one mounts. Long enough to read
 * as a cascade, short enough that a whole page has streamed in under a second.
 */
const REVEAL_INTERVAL_MS = 75;

function subscribeToReducedMotion(onChange: () => void) {
  const query = window.matchMedia("(prefers-reduced-motion: reduce)");
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function serverPrefersReducedMotion() {
  return false;
}

/** SSR-safe read of the OS "reduce motion" setting. */
function usePrefersReducedMotion() {
  return useSyncExternalStore(subscribeToReducedMotion, prefersReducedMotion, serverPrefersReducedMotion);
}

/** Measure before the browser paints on the client, no-op in the server render. */
const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * How many items of a grid to mount right now.
 *
 * The first row mounts immediately, then each subsequent row follows on a
 * short timer. Only mounted cards start fetching their artwork, so a page
 * fills line by line instead of firing every image request at once.
 *
 * `step` is the live column count, so a "row" stays a real row at every
 * breakpoint. `resetKey` starts the cascade again for a new result set
 * (filter, sort, page or tab).
 */
export function useProgressiveReveal(total: number, step: number, resetKey: string) {
  const safeStep = Math.max(1, Math.floor(step) || 1);
  const reducedMotion = usePrefersReducedMotion();
  const firstRow = Math.min(total, safeStep);
  const [revealed, setRevealed] = useState(firstRow);
  const [seenKey, setSeenKey] = useState(resetKey);

  // A new result set starts from the first row. Updating during render (the
  // same pattern the page uses for its paged key) avoids one frame of stale
  // cards when a filter or page changes.
  if (seenKey !== resetKey) {
    setSeenKey(resetKey);
    setRevealed(firstRow);
  }

  // Data can arrive after mount or grow while more pages stream in. Always
  // keep at least the first row, and never more than the current total. On the
  // render that sees a new key, use the first row even before the state above
  // has committed, so stale cards can never paint.
  const visible =
    seenKey === resetKey ? Math.min(total, Math.max(revealed, firstRow)) : firstRow;

  useEffect(() => {
    if (reducedMotion || visible >= total) return;
    const timer = window.setTimeout(() => {
      setRevealed(Math.min(total, visible + safeStep));
    }, REVEAL_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [visible, total, safeStep, reducedMotion]);

  return reducedMotion ? total : visible;
}

/**
 * Live column count of a CSS grid, so reveal batches line up with the rendered
 * rows at every breakpoint and when the dense/compact toggle changes.
 *
 * Attach the returned `gridRef` to the element that owns the grid classes.
 */
export function useGridColumnCount(fallback = 4, measureKey?: unknown) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [columns, setColumns] = useState(fallback);
  const gridRef = useCallback((node: HTMLDivElement | null) => setElement(node), []);

  useIsomorphicLayoutEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const template = window.getComputedStyle(element).gridTemplateColumns;
      const count = template.split(/\s+/).filter(Boolean).length;
      if (count > 0) setColumns(count);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, measureKey]);

  return { gridRef, columns };
}
