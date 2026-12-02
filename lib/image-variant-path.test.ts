import assert from "node:assert/strict";
import test from "node:test";
import { imageVariantPath, pickVariantWidth } from "./image-variant-path.ts";

const CONFIG = {
  imageSizes: [32, 64, 128, 256, 384],
  deviceSizes: [640, 828, 1080, 1600],
  dir: "/_img",
};

test("maps local raster images to their static WebP variant", () => {
  assert.equal(
    imageVariantPath("/art/nft/1.png", 828, CONFIG),
    "/_img/art/nft/1.png-828.webp",
  );
  assert.equal(
    imageVariantPath("/brand/ariwa-icon.webp", 64, CONFIG),
    "/_img/brand/ariwa-icon.webp-64.webp",
  );
  assert.equal(
    imageVariantPath("/litvm/poster-city.jpg", 640, CONFIG),
    "/_img/litvm/poster-city.jpg-640.webp",
  );
});

test("keeps sources with the same name but different extensions apart", () => {
  assert.notEqual(
    imageVariantPath("/art/nft/1.png", 256, CONFIG),
    imageVariantPath("/art/nft/1.webp", 256, CONFIG),
  );
});

test("drops query strings from local sources", () => {
  assert.equal(
    imageVariantPath("/art/nft/1.png?v=2", 256, CONFIG),
    "/_img/art/nft/1.png-256.webp",
  );
});

test("leaves sources the build does not generate untouched", () => {
  for (const src of [
    "https://example.com/a.png",
    "//cdn.example.com/a.png",
    "/api/launchpad/image/1.png",
    "/_next/static/media/a.1234.png",
    "/_img/art/nft/1.png-256.webp",
    "/file.svg",
    "/art/clip.gif",
  ]) {
    assert.equal(imageVariantPath(src, 256, CONFIG), src);
  }
});

test("rounds widths up to the nearest generated width", () => {
  assert.equal(pickVariantWidth(32, CONFIG), 32);
  assert.equal(pickVariantWidth(100, CONFIG), 128);
  assert.equal(pickVariantWidth(1080, CONFIG), 1080);
  assert.equal(pickVariantWidth(4000, CONFIG), 1600);
});
