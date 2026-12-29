/**
 * Most collections use their X header as banner, stored at its largest size
 * (up to 580 KB). X serves the same picture smaller under a different last
 * path segment, so the browser can pick the size it needs.
 *
 * Pure (no `@/` imports) so the node test runner can load it directly.
 */
const X_BANNER = /^(https:\/\/pbs\.twimg\.com\/profile_banners\/\d+\/\d+)(?:\/\d+x\d+)?$/;
const X_SIZES = [[600, 200], [1080, 360], [1500, 500]] as const;

/** `srcset` for an X header, or undefined for any other picture. */
export function bannerSrcSet(url: string | undefined): string | undefined {
  const base = url && X_BANNER.exec(url)?.[1];
  return base ? X_SIZES.map(([w, h]) => `${base}/${w}x${h} ${w}w`).join(", ") : undefined;
}
