import assert from "node:assert/strict";
import test from "node:test";
import { foldCancelledOffers, joinActivity, newestPerGroup, thinGroups } from "./activity-groups.ts";
import type { ActivityItem, ActivityKind } from "./types";

const item = (n: number, kind: ActivityKind, offerId?: bigint): ActivityItem => ({
  key: `0x${n}:0`, kind, collection: "0x1", tokenId: 1n, txHash: `0x${n}`, blockNumber: BigInt(n), logIndex: 0, timestamp: n, offerId,
});

test("activity: offers cannot push out sales", () => {
  const rows = [...Array.from({ length: 50 }, (_, i) => item(100 - i, i % 2 ? "offer" : "offer_cancelled")), item(5, "listing"), item(4, "sale")];
  const kept = newestPerGroup(rows, (r) => r.kind, 30);
  assert.equal(kept.length, 32);
  assert.deepEqual(kept.slice(-2).map((r) => r.kind), ["listing", "sale"]);
  assert.deepEqual(thinGroups(rows, ["sale", "listing", "offer"], 10), ["sale", "listing"]);
});

test("activity: cancelled offers fold away, open ones stay", () => {
  const rows = [item(5, "offer_cancelled", 1n), item(4, "offer", 1n), item(3, "collection_offer", 2n), item(2, "offer_cancelled", 9n), item(1, "sale", 0n)];
  const { items, hidden } = foldCancelledOffers(rows);
  assert.deepEqual(items.map((i) => i.key), ["0x3:0", "0x1:0"]);
  assert.equal(hidden, 3);
});

test("activity: joined lists are unique and newest first", () => {
  const joined = joinActivity([[item(3, "offer"), item(1, "sale")], undefined, [item(2, "sale"), item(1, "sale")]]);
  assert.deepEqual(joined.map((i) => i.blockNumber), [3n, 2n, 1n]);
});
