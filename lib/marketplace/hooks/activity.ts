"use client";

import { queryOptions, useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import type { Address, PublicClient } from "viem";
import { fetchActivityFeed, fetchMarketActivity, fetchMarketSales, fetchTokenTransfers, mergeActivity } from "../activity";
import { IS_MARKETPLACE_CONFIGURED } from "../config";
import { useCachedValue, writeCache } from "../persistence";
import { deserializeSales, salesCacheKey, serializeSales, type CachedSale } from "../sales-cache";
import type { ActivityItem } from "../types";

export function useMarketActivity(filter: {
  collection?: Address;
  tokenId?: bigint;
  account?: Address;
  enabled?: boolean;
}) {
  const client = usePublicClient();
  return useQuery({
    queryKey: [
      "market",
      "activity",
      filter.collection?.toLowerCase() ?? "all",
      filter.tokenId?.toString() ?? "all",
      filter.account?.toLowerCase() ?? "all",
    ],
    enabled: IS_MARKETPLACE_CONFIGURED && filter.enabled !== false,
    refetchInterval: 30_000,
    staleTime: 15_000,
    queryFn: () =>
      fetchMarketActivity(client, {
        collection: filter.collection,
        tokenId: filter.tokenId,
        account: filter.account,
      }),
  });
}

/**
 * Sales over the last `lookbackSeconds` (null: all of them), newest first.
 * Feeds every volume / sales / change / trend figure on the home table and the
 * collections page. Use `salesLookback(period)` for the lookback: periods that
 * share a tier share this cached query, which is what keeps switching 1h / 6h /
 * 24h instant.
 *
 * The last result is also written to localStorage, so a reload paints the
 * column with the previous numbers and revalidates in the background instead
 * of showing skeletons. Shared with the hover prefetch (`prefetchMarketplace`).
 */
export function marketSalesQueryOptions(client: PublicClient | undefined, lookbackSeconds: number | null) {
  const cacheKey = salesCacheKey(lookbackSeconds);
  return queryOptions({
    queryKey: ["market", "sales", lookbackSeconds ?? "all"],
    enabled: IS_MARKETPLACE_CONFIGURED && Boolean(client),
    refetchInterval: 30_000,
    staleTime: 15_000,
    queryFn: async (): Promise<ActivityItem[]> => {
      const items = await fetchMarketSales(client, lookbackSeconds);
      writeCache(cacheKey, serializeSales(items));
      return items;
    },
  });
}

export function useMarketSales(lookbackSeconds: number | null) {
  const client = usePublicClient();
  const cached = useCachedValue<CachedSale[]>(salesCacheKey(lookbackSeconds));
  return useQuery({
    ...marketSalesQueryOptions(client, lookbackSeconds),
    // Instant paint on repeat visits; the query still revalidates immediately.
    placeholderData: cached ? deserializeSales(cached.data) : undefined,
  });
}

/** Rows in the home "Latest activity" feed. */
export const MARKET_FEED_SIZE = 10;

export function activityFeedQueryOptions(client: PublicClient | undefined, feedSize: number) {
  return queryOptions({
    queryKey: ["market", "activity", "feed", feedSize],
    enabled: IS_MARKETPLACE_CONFIGURED,
    refetchInterval: 30_000,
    staleTime: 15_000,
    queryFn: () => fetchActivityFeed(client, feedSize),
  });
}

/** The newest sales and listings for the home page's latest-activity feed. */
export function useActivityFeed(feedSize: number) {
  const client = usePublicClient();
  return useQuery(activityFeedQueryOptions(client, feedSize));
}

/** Item history: marketplace events plus mints and transfers. */
export function useTokenHistory(collection: Address | undefined, tokenId: bigint | undefined) {
  const client = usePublicClient();
  return useQuery({
    queryKey: ["market", "history", collection?.toLowerCase(), tokenId?.toString()],
    enabled: IS_MARKETPLACE_CONFIGURED && Boolean(collection) && tokenId !== undefined,
    refetchInterval: 30_000,
    staleTime: 15_000,
    queryFn: async () => {
      const [market, transfers] = await Promise.all([
        fetchMarketActivity(client, { collection, tokenId }),
        fetchTokenTransfers(client, collection!, tokenId!).catch(() => []),
      ]);
      return mergeActivity(market, transfers);
    },
  });
}
