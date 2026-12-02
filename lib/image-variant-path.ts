/**
 * Maps a `next/image` source to its pre-generated static WebP variant.
 *
 * Pure and config-driven so it can be unit-tested without the JSON import;
 * lib/image-loader.ts wires it to lib/image-variants.json, and
 * scripts/gen-image-variants.mjs writes the files it points at.
 */

export interface ImageVariantConfig {
  imageSizes: number[];
  deviceSizes: number[];
  /** Public URL prefix of the generated files, e.g. "/_img". */
  dir: string;
}

const RASTER = /\.(png|jpe?g|webp|avif)$/i;

/** The smallest generated width that covers `width` (or the largest one). */
export function pickVariantWidth(width: number, config: ImageVariantConfig): number {
  const widths = [...config.imageSizes, ...config.deviceSizes].sort((a, b) => a - b);
  return widths.find((candidate) => candidate >= width) ?? widths[widths.length - 1];
}

/**
 * Returns the static variant URL for a local raster image, or `src` unchanged
 * for anything the build does not pre-generate: remote URLs, API routes,
 * Next's own static media, SVGs and already-generated variants.
 */
export function imageVariantPath(
  src: string,
  width: number,
  config: ImageVariantConfig,
): string {
  if (
    !src.startsWith("/") ||
    src.startsWith("//") ||
    src.startsWith("/_next/") ||
    src.startsWith("/api/") ||
    src.startsWith(`${config.dir}/`)
  ) {
    return src;
  }

  const pathname = src.split(/[?#]/, 1)[0];
  if (!RASTER.test(pathname)) return src;

  return `${config.dir}${pathname}-${pickVariantWidth(width, config)}.webp`;
}
