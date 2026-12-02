import assert from "node:assert/strict";
import test from "node:test";
import { deserializeSales, salesCacheKey, serializeSales, type CachedSale } from "./sales-cache.ts";
import type { ActivityItem } from "./types.ts";

const COLLECTION = "0x00000000000000000000000000000000000000A1" as ActivityItem["collection"];
const CURRENCY = "0x0000000000000000000000000000000000000000" as ActivityItem["currency"];

const sale = (price: bigint, timestamp = 1_800_000_000): ActivityItem => ({
  key: "tx:1",
  kind: "sale",
  collection: COLLECTION,
  tokenId: 1n,
  price,
  currency: CURRENCY,
  txHash: "0xabc",
  blockNumber: 10n,
  logIndex: 1,
  timestamp,
});

test("sales cache: keeps only the fields the volume columns read", () => {
  const rows = serializeSales([sale(123n)]);
  assert.deepEqual(rows, [{ c: COLLECTION.toLowerCase(), t: 1_800_000_000, p: "123", cur: CURRENCY }]);
});

test("sales cache: round-trips big prices without losing precision", () => {
  const price = 2n ** 200n + 7n;
  const [row] = serializeSales([sale(price)]);
  const [item] = deserializeSales([row]);
  assert.equal(item.price, price);
  assert.equal(item.kind, "sale");
  assert.equal(item.collection, COLLECTION.toLowerCase());
  assert.equal(item.timestamp, 1_800_000_000);
});

test("sales cache: ignores non-sales and sales without a price/currency", () => {
  const listing = { ...sale(1n), kind: "listing" as const };
  const priceless = { ...sale(1n), price: undefined };
  assert.deepEqual(serializeSales([listing, priceless]), []);
});

test("sales cache: drops malformed rows instead of throwing", () => {
  const rows = [
    { c: COLLECTION.toLowerCase(), t: 1_800_000_000, p: "not-a-number", cur: CURRENCY },
    { c: COLLECTION.toLowerCase(), t: Number.NaN, p: "1", cur: CURRENCY },
    { c: 1, t: 1_800_000_000, p: "1", cur: CURRENCY },
    { c: COLLECTION.toLowerCase(), t: 1_800_000_000, p: "5", cur: CURRENCY },
  ] as unknown as CachedSale[];
  const out = deserializeSales(rows);
  assert.equal(out.length, 1);
  assert.equal(out[0].price, 5n);
});

test("sales cache: every lookback tier gets its own key", () => {
  assert.notEqual(salesCacheKey(2 * 86_400), salesCacheKey(14 * 86_400));
  assert.equal(salesCacheKey(null), "ariwa.market.sales.v1.all");
  assert.equal(salesCacheKey(2 * 86_400), "ariwa.market.sales.v1.172800");
});
