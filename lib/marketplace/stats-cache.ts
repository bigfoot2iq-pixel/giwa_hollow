import type { Address } from "viem";
import { readCache, writeCache } from "./persistence";

/**
 * Persisted on-chain stats for the collection tables (total volume, sales,
 * owners, supply). These are the last columns that still waited on an RPC read
 * after the floor and 24h volume were instant. One key holds every collection
 * so the home table and the collections table share a single subscription.
 */

export const STATS_CACHE = "ariwa.market.stats.v1";

/** A day: the live read still starts immediately; this only decides what paints first. */
export const STATS_CACHE_MAX_AGE_MS = 24 * 60 * 60_000;

export interface CachedStats {
  sales: number;
  /** [currency, amount in wei] pairs. */
  volume: [string, string][];
  supply?: number;
  owners?: number;
}

/** Lower-case collection address -> its stats. */
export type StatsCache = Record<string, CachedStats>;

export function cachedStats(
  cache: StatsCache | undefined,
  collection: Address | undefined,
): CachedStats | undefined {
  if (!cache || !collection) return undefined;
  return cache[collection.toLowerCase()];
}

/** Rebuild the runtime shape (Map of bigint volumes) from the cache. */
export function hydrateStats(stats: CachedStats): {
  sales: number;
  volumeByCurrency: Map<string, bigint>;
  supply?: number;
  owners?: number;
} {
  const volumeByCurrency = new Map<string, bigint>();
  for (const [currency, amount] of Array.isArray(stats.volume) ? stats.volume : []) {
    try {
      volumeByCurrency.set(currency, BigInt(amount));
    } catch {
      // A corrupt row just drops that currency; the live read replaces it.
    }
  }
  return { sales: stats.sales, volumeByCurrency, supply: stats.supply, owners: stats.owners };
}

export function storeStats(
  collection: Address,
  stats: { sales: number; volumeByCurrency: Map<string, bigint>; supply?: number; owners?: number },
): void {
  const key = collection.toLowerCase();
  const volume = [...stats.volumeByCurrency.entries()].map(
    ([currency, amount]) => [currency, amount.toString()] as [string, string],
  );
  const current = readCache<StatsCache>(STATS_CACHE)?.data ?? {};
  const prev = current[key];
  const prevVolume = Array.isArray(prev?.volume) ? prev.volume : [];
  if (
    prev &&
    prev.sales === stats.sales &&
    prev.supply === stats.supply &&
    prev.owners === stats.owners &&
    prevVolume.length === volume.length &&
    prevVolume.every(([currency, amount], i) => currency === volume[i][0] && amount === volume[i][1])
  ) {
    return;
  }
  writeCache(STATS_CACHE, {
    ...current,
    [key]: { sales: stats.sales, volume, supply: stats.supply, owners: stats.owners },
  });
}
