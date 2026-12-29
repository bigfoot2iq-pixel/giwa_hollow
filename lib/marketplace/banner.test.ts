import assert from "node:assert/strict";
import test from "node:test";
import { bannerSrcSet } from "./banner.ts";

test("X headers offer smaller sizes; other pictures are left alone", () => {
  const base = "https://pbs.twimg.com/profile_banners/82004527/1788001277";
  const expected = `${base}/600x200 600w, ${base}/1080x360 1080w, ${base}/1500x500 1500w`;
  assert.equal(bannerSrcSet(`${base}/1500x500`), expected);
  assert.equal(bannerSrcSet(base), expected);
  assert.equal(bannerSrcSet("/brand/ariwa-banner.jpg"), undefined);
  assert.equal(bannerSrcSet("https://example.com/profile_banners/1/2/1500x500"), undefined);
  assert.equal(bannerSrcSet(undefined), undefined);
});
