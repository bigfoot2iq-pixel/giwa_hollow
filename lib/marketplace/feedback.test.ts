import assert from "node:assert/strict";
import { test } from "node:test";
import { clean, isFeedbackId, newFeedbackId, sniffImageExt } from "./feedback.ts";

test("feedback ids sort newest first and validate", () => {
  const older = newFeedbackId(1_700_000_000_000);
  const newer = newFeedbackId(1_800_000_000_000);
  assert.ok(isFeedbackId(older) && isFeedbackId(newer));
  assert.ok(newer < older);
  assert.equal(isFeedbackId("../etc"), false);
});

test("sniffImageExt trusts bytes, not names", () => {
  assert.equal(sniffImageExt(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0])), "png");
  assert.equal(sniffImageExt(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "jpg");
  assert.equal(sniffImageExt(new TextEncoder().encode("<svg onload=alert(1)>")), null);
});

test("clean trims and caps", () => {
  assert.equal(clean("  hi\u0000 ", 10), "hi");
  assert.equal(clean("abcdef", 3), "abc");
  assert.equal(clean("   ", 3), null);
});
