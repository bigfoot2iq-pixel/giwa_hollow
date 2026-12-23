/** Builds the snapshot files. Pure. */
import { SNAPSHOT_VERSION, type MarketSnapshot, type SnapshotCollection } from "../marketplace/snapshot.ts";
import { isVisible, type Book, type CollectionMeta, type Meta } from "./state.ts";

export function marketBody(meta: Meta, now: number): string {
  const snapshot: MarketSnapshot = {
    v: SNAPSHOT_VERSION,
    generatedAt: now,
    block: meta.cursor,
    // A collection appears once its book file exists: a cached 404 would stick.
    collections: meta.collections
      .filter((c) => c.bookAt > 0)
      .map(
        (c): SnapshotCollection => ({
          address: c.address,
          enabled: c.enabled,
          royaltyBps: c.royaltyBps,
          royaltyReceiver: c.royaltyReceiver,
          addedAt: c.addedAt,
          metadata: c.metadata,
          listed: c.listed,
          floors: c.floors,
          bestOffers: c.bestOffers,
          sales: c.sales,
          volume: c.volume,
          supply: c.supply,
          owners: c.owners,
        }),
      ),
    feed: meta.feed,
  };
  return JSON.stringify(snapshot);
}

export function bookBody(meta: Meta, collection: CollectionMeta, book: Book, now: number): string {
  const listings: string[] = [];
  const offers: string[] = [];
  if (collection.enabled) {
    for (const l of book.listings.values()) if (isVisible(l, now) && meta.currencies[l.currency]) listings.push(l.line);
    for (const o of book.offers.values()) if (o.expiry > now && meta.currencies[o.currency]) offers.push(o.line);
  }
  return (
    `{"v":${SNAPSHOT_VERSION},"generatedAt":${now},"block":${meta.cursor},"collection":"${collection.address}",` +
    `"listings":[${listings.join(",")}],"offers":[${offers.join(",")}],"activity":[${book.activity.join(",")}]}`
  );
}

/** `tiers`: stored partition texts per tier, oldest first. */
export function salesBody(meta: Meta, tiers: Record<string, string[]>, now: number): string {
  const lists = Object.entries(tiers).map(
    ([id, parts]) => `"${id}":[${parts.filter(Boolean).join("\n").replaceAll("\n", ",")}]`,
  );
  return `{"v":${SNAPSHOT_VERSION},"generatedAt":${now},"block":${meta.cursor},"tiers":{${lists.join(",")}}}`;
}

/** Wrap the database's JSON object without parsing it. Null when it is not an object. */
export function pointsBody(json: string, now: number): string | null {
  const text = json.trim();
  if (!text.startsWith("{") || !text.includes('"rules"')) return null;
  return `{"v":${SNAPSHOT_VERSION},"generatedAt":${now},${text.slice(1)}`;
}
