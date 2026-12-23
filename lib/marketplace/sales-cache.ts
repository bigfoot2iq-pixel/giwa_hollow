/**
 * Compact on-disk form of the sale events that feed the volume columns.
 *
 * The home table and the collections rankings only ever read a sale's
 * collection, timestamp, price and currency, so those are all we persist.
 * Keeping the shape minimal matters: localStorage is synchronous, and the
 * "All" tier can hold hundreds of sales. BigInts are stored as decimal
 * strings because JSON has no bigint.
 *
 * Pure (no `@/` imports) so the node test runner can load it directly.
 */
import type { ActivityItem } from "./types";

/** One cached sale: collection, timestamp, price (wei), currency. */
export interface CachedSale {
  /** Lower-case collection address. */
  c: string;
  /** Unix seconds. */
  t: number;
  /** Price in wei, decimal string. */
  p: string;
  /** Lower-case currency address. */
  cur: string;
  /** Sales folded into this row, when more than one. */
  n?: number;
}

/** localStorage key for one lookback tier ("all" for the full history). */
export function salesCacheKey(lookbackSeconds: number | null): string {
  return `ariwa.market.sales.v1.${lookbackSeconds ?? "all"}`;
}

/** The sales worth persisting, in the smallest useful shape. */
export function serializeSales(items: readonly (ActivityItem & { count?: number })[]): CachedSale[] {
  const out: CachedSale[] = [];
  for (const item of items) {
    if (item.kind !== "sale" || item.price === undefined || !item.currency) continue;
    out.push({
      c: item.collection.toLowerCase(),
      t: item.timestamp,
      p: item.price.toString(),
      cur: item.currency.toLowerCase(),
      ...(item.count !== undefined && item.count !== 1 ? { n: item.count } : {}),
    });
  }
  return out;
}

/**
 * Rebuild sale items from the cache. Only the fields the volume columns read
 * are real; the rest are placeholders, so cached rows must never be treated as
 * the latest activity feed.
 */
export function deserializeSales(rows: readonly CachedSale[]): (ActivityItem & { count?: number })[] {
  const out: (ActivityItem & { count?: number })[] = [];
  rows.forEach((row, index) => {
    if (typeof row?.c !== "string" || typeof row?.p !== "string" || typeof row?.cur !== "string") return;
    if (typeof row.t !== "number" || !Number.isFinite(row.t)) return;
    let price: bigint;
    try {
      price = BigInt(row.p);
    } catch {
      return;
    }
    out.push({
      key: `cached:${index}`,
      kind: "sale",
      collection: row.c as ActivityItem["collection"],
      tokenId: null,
      price,
      currency: row.cur as ActivityItem["currency"],
      txHash: "0x",
      blockNumber: 0n,
      logIndex: 0,
      timestamp: row.t,
      ...(typeof row.n === "number" && Number.isFinite(row.n) ? { count: row.n } : {}),
    });
  });
  return out;
}
