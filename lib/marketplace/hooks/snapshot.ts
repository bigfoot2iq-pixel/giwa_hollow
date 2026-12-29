"use client";

import { queryOptions, useQuery } from "@tanstack/react-query";
import { idle } from "../idle";
import { useCachedValue, writeCache } from "../persistence";
import { type MarketSnapshot } from "../snapshot";
import {
  SNAPSHOTS_ENABLED,
  SnapshotUnavailable,
  parseMarketSnapshot,
  pins,
  snapshots,
} from "../snapshot-client";

const MARKET_CACHE = "ariwa.market.snapshot.v1";
/** It only has to survive until the next visit, so it need not follow every tick. */
const MARKET_CACHE_WRITE_MS = 5 * 60_000;
let cachedAt = 0;

/** Per tab, so tabs that lost the snapshots together do not poll in step. */
const FALLBACK_POLL_MS = 60_000 + Math.random() * 30_000;

/**
 * A query's poll interval: `legacy` with snapshots off, `snapshot` with them
 * on, and a slow one while a snapshot outage has everybody on the chain
 * (`slowdown` stretches it further for expensive reads). With snapshots on, a
 * tab nobody is using polls less.
 */
export function pollEvery(legacy: number, snapshot: number, slowdown = 1): number | (() => number) {
  if (!SNAPSHOTS_ENABLED) return legacy;
  return () => idle.interval(snapshots.isDegraded() ? Math.max(snapshot, FALLBACK_POLL_MS * slowdown) : snapshot);
}

/** Poll interval for data only the chain has (a wallet's own rows). */
export const pollDirect = (legacy: number): number | (() => number) =>
  SNAPSHOTS_ENABLED ? () => idle.interval(Math.max(legacy, 60_000)) : legacy;

/** How often market.json and what comes from it are read. */
export const MARKET_POLL_MS = 30_000;

/**
 * Read from the snapshots, or from the chain when they are off, unavailable,
 * or older than the user's own last transaction (`read` returns undefined).
 */
export async function fromSnapshot<T>(read: () => Promise<T | undefined>, direct: () => Promise<T>): Promise<T> {
  if (SNAPSHOTS_ENABLED) {
    try {
      const value = await read();
      if (value !== undefined) return value;
    } catch (error) {
      if (!(error instanceof SnapshotUnavailable)) throw error;
    }
  }
  return direct();
}

/** market.json for a query that is about `address` (or the whole market). */
export async function marketFor(address?: string): Promise<MarketSnapshot | undefined> {
  const market = await snapshots.market();
  return pins.needsDirect(market.block, address) ? undefined : market;
}

export const marketSnapshotQuery = queryOptions({
  queryKey: ["market", "snapshot"],
  enabled: SNAPSHOTS_ENABLED,
  refetchInterval: pollEvery(MARKET_POLL_MS, MARKET_POLL_MS),
  staleTime: 10_000,
  queryFn: async (): Promise<MarketSnapshot | null> => {
    try {
      const market = await snapshots.market();
      if (Date.now() - cachedAt > MARKET_CACHE_WRITE_MS) {
        cachedAt = Date.now();
        writeCache(MARKET_CACHE, market);
      }
      return market;
    } catch (error) {
      if (error instanceof SnapshotUnavailable) return null;
      throw error;
    }
  },
});

function parseCached(value: unknown): MarketSnapshot | undefined {
  try {
    return parseMarketSnapshot(value);
  } catch {
    return undefined;
  }
}

/** The live market snapshot: undefined while loading, null when readers must use the chain. */
export function useMarketSnapshot(): MarketSnapshot | null | undefined {
  const cached = useCachedValue<unknown>(MARKET_CACHE);
  const query = useQuery({
    ...marketSnapshotQuery,
    // Paints a return visit at once; the live file replaces it.
    placeholderData: () => (cached ? parseCached(cached.data) : undefined),
  });
  if (!SNAPSHOTS_ENABLED || query.isError) return null;
  return query.data;
}
