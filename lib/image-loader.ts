"use client";

import variants from "./image-variants.json";
import { imageVariantPath } from "./image-variant-path";

/**
 * Global `next/image` loader (see `images.loaderFile` in next.config.ts).
 *
 * Local art is served from WebP files generated at build time
 * (scripts/gen-image-variants.mjs) instead of `/_next/image`, so image
 * requests are static assets rather than Worker invocations. Remote and API
 * sources load as-is.
 */
export default function imageLoader({
  src,
  width,
}: {
  src: string;
  width: number;
  quality?: number;
}): string {
  return imageVariantPath(src, width, variants);
}
