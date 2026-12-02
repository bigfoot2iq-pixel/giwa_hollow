import assert from "node:assert/strict";
import test from "node:test";
import { BIGINT_CODEC, JSON_CODEC } from "./cache-codec.ts";

test("bigint codec round-trips bigints in nested orders", () => {
  const value = {
    data: {
      "0xabc": [
        { id: 1n, tokenId: 2n ** 200n, price: 10n ** 18n, seller: "0xdef", active: true },
      ],
    },
    savedAt: 123,
  };
  assert.deepEqual(BIGINT_CODEC.parse(BIGINT_CODEC.stringify(value)), value);
});

test("bigint codec leaves plain strings, numbers, booleans and null alone", () => {
  const value = { a: "0x1", b: 2, c: false, d: null, e: ["x", 3] };
  assert.deepEqual(BIGINT_CODEC.parse(BIGINT_CODEC.stringify(value)), value);
});

test("json codec round-trips plain data", () => {
  const value = { a: 1, b: ["x"], c: true, d: null };
  assert.deepEqual(JSON_CODEC.parse(JSON_CODEC.stringify(value)), value);
});

test("codecs have distinct snapshot ids", () => {
  assert.notEqual(JSON_CODEC.id, BIGINT_CODEC.id);
});
