"use client";

import NextLink from "next/link";
import {
  forwardRef,
  useState,
  type ComponentPropsWithoutRef,
  type FocusEvent,
  type MouseEvent,
  type TouchEvent,
} from "react";

type LinkProps = ComponentPropsWithoutRef<typeof NextLink>;

/**
 * `next/link` that prefetches on intent instead of on sight.
 *
 * The default `<Link>` prefetches every route it can see. Each prefetch is a
 * Worker invocation on Cloudflare, and the header alone links seven routes, so
 * one page view cost about seven extra requests. That traffic counts against
 * the Workers daily request limit even when nobody clicks.
 *
 * This wrapper turns prefetching on only after the user shows intent (hover,
 * touch or keyboard focus), following the hover-prefetch pattern in the
 * Next.js prefetching guide. An explicit `prefetch` prop still wins.
 */
export const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link(
  { prefetch, onMouseEnter, onTouchStart, onFocus, ...props },
  ref,
) {
  const [intent, setIntent] = useState(false);
  const resolvedPrefetch =
    prefetch !== undefined ? prefetch : intent ? null : false;

  return (
    <NextLink
      ref={ref}
      prefetch={resolvedPrefetch}
      onMouseEnter={(event: MouseEvent<HTMLAnchorElement>) => {
        setIntent(true);
        onMouseEnter?.(event);
      }}
      onTouchStart={(event: TouchEvent<HTMLAnchorElement>) => {
        setIntent(true);
        onTouchStart?.(event);
      }}
      onFocus={(event: FocusEvent<HTMLAnchorElement>) => {
        setIntent(true);
        onFocus?.(event);
      }}
      {...props}
    />
  );
});

export default Link;
