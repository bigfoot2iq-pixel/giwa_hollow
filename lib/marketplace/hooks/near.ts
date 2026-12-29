"use client";

import { useEffect, useState } from "react";

/**
 * True once the element holding `ref` is about to scroll into view, and from
 * then on. For sections whose data is not worth loading for a visitor who
 * never reaches them.
 */
export function useNearViewport(margin = "700px 0px") {
  const [element, ref] = useState<HTMLElement | null>(null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    if (near || !element) return;
    if (typeof IntersectionObserver === "undefined") {
      const timer = window.setTimeout(() => setNear(true), 0);
      return () => window.clearTimeout(timer);
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: margin },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [near, element, margin]);

  return { ref, near };
}
