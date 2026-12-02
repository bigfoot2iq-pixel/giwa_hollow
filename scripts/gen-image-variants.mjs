#!/usr/bin/env node
/**
 * Pre-generate resized WebP copies of every raster image in `public/`.
 *
 * Why: on Cloudflare every `/_next/image` request runs the Worker (and the
 * Images binding). The site's art made that the single biggest source of
 * Worker requests, which count against the Workers daily request limit.
 * Files under `public/` are served as static assets instead: free, unlimited
 * and cached at the edge, with no Worker invocation.
 *
 * The custom `next/image` loader (lib/image-loader.ts) maps
 * `<Image src="/art/nft/1.png" />` at width W to `/_img/art/nft/1.png-W.webp`.
 * This script writes those files for every width in `next.config.ts`
 * (`images.imageSizes` + `images.deviceSizes`). Images are never enlarged:
 * when W is wider than the source, the file holds the source size.
 *
 * Output goes to `public/_img/` (git-ignored). It runs automatically before
 * `next build` and `next dev` (npm `prebuild` / `predev`), and skips files
 * that are already newer than their source.
 */
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = path.join(ROOT, "public");

// Shared with next.config.ts and lib/image-loader.ts.
const variants = JSON.parse(
  await readFile(path.join(ROOT, "lib", "image-variants.json"), "utf8"),
);
const OUT_DIR = path.join(PUBLIC_DIR, variants.dir.replace(/^\//, ""));
const VARIANT_WIDTHS = [...variants.imageSizes, ...variants.deviceSizes];
const QUALITY = 75;
const RASTER = /\.(png|jpe?g|webp|avif)$/i;
// Marketplace thumbnails are already sized WebP (scripts/build-marketplace-
// assets.mjs) and rendered with plain <img>; resizing thousands of them again
// would only bloat the build.
const SKIP_DIRS = new Set([path.join(PUBLIC_DIR, "marketplace")]);

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (full === OUT_DIR || SKIP_DIRS.has(full)) continue;
      yield* walk(full);
    } else if (RASTER.test(entry.name)) {
      yield full;
    }
  }
}

async function isFresh(target, sourceMtimeMs) {
  try {
    return (await stat(target)).mtimeMs >= sourceMtimeMs;
  } catch {
    return false;
  }
}

async function main() {
  const started = Date.now();
  let written = 0;
  let skipped = 0;
  let sources = 0;

  for await (const source of walk(PUBLIC_DIR)) {
    sources += 1;
    const rel = path.relative(PUBLIC_DIR, source);
    const { mtimeMs } = await stat(source);
    const targetDir = path.join(OUT_DIR, path.dirname(rel));
    const base = path.basename(rel);

    const pending = [];
    for (const width of VARIANT_WIDTHS) {
      const target = path.join(targetDir, `${base}-${width}.webp`);
      if (await isFresh(target, mtimeMs)) {
        skipped += 1;
      } else {
        pending.push({ width, target });
      }
    }
    if (pending.length === 0) continue;

    await mkdir(targetDir, { recursive: true });
    // Decode once per source; animated images keep only their first frame.
    const input = await sharp(source).toBuffer();
    await Promise.all(
      pending.map(({ width, target }) =>
        sharp(input)
          .resize({ width, withoutEnlargement: true })
          .webp({ quality: QUALITY })
          .toFile(target),
      ),
    );
    written += pending.length;
  }

  console.log(
    `[images] ${sources} sources, ${written} variants written, ${skipped} up to date (${Date.now() - started} ms)`,
  );
}

main().catch((error) => {
  console.error("[images] Could not generate image variants:", error);
  process.exit(1);
});
