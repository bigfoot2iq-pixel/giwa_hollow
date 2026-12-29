"use client";

import { useMemo } from "react";
import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import type { Address, PublicClient } from "viem";
import { fetchActivityFeed, fetchMarketActivity, fetchMarketSales, fetchTokenTransfers, mergeActivity } from "../activity";
import { joinActivity, thinGroups, type ActivityGroup } from "../activity-groups";
import { IS_MARKETPLACE_CONFIGURED } from "../config";
import { useCachedValue, writeCache } from "../persistence";
import { deserializeSales, salesCacheKey, serializeSales, type CachedSale } from "../sales-cache";
import { SALES_INTERVAL_SECONDS } from "../snapshot";
import { activityFromSnapshot, pins, salesFromSnapshot, snapshots, type MarketSale } from "../snapshot-client";
import type { ActivityItem } from "../types";
import { MARKET_POLL_MS, fromSnapshot, marketFor, pollDirect, pollEvery } from "./snapshot";

/** What each sales cache holds, so an unchanged minute does not rewrite it. */
const storedSales = new Map<string, { items: MarketSale[]; at: number }>();
/** Rewritten anyway after this long: placeholders expire by age. */
const SALES_CACHE_REFRESH_MS = 10 * 60_000;

function storeSales(cacheKey: string, items: MarketSale[]): void {
  const stored = storedSales.get(cacheKey);
  if (stored?.items === items && Date.now() - stored.at < SALES_CACHE_REFRESH_MS) return;
  storedSales.set(cacheKey, { items, at: Date.now() });
  writeCache(cacheKey, serializeSales(items));
}

export function useMarketActivity(filter: {
  collection?: Address;
  tokenId?: bigint;
  account?: Address;
  enabled?: boolean;
}) {
  const client = usePublicClient();
  const collectionOnly = Boolean(filter.collection) && filter.tokenId === undefined && !filter.account;
  return useQuery({
    queryKey: [
      "market",
      "activity",
      filter.collection?.toLowerCase() ?? "all",
      filter.tokenId?.toString() ?? "all",
      filter.account?.toLowerCase() ?? "all",
    ],
    enabled: IS_MARKETPLACE_CONFIGURED && filter.enabled !== false,
    refetchInterval: collectionOnly ? pollEvery(30_000, 30_000) : pollDirect(30_000),
    // Polling stops in a hidden tab; catch up as soon as it is looked at again.
    refetchOnWindowFocus: true,
    staleTime: 15_000,
    queryFn: () => {
      const direct = () =>
        fetchMarketActivity(client, {
          collection: filter.collection,
          tokenId: filter.tokenId,
          account: filter.account,
        });
      // Only a collection's own feed is published; an account's or a token's
      // history stays an explorer query.
      if (!collectionOnly) return direct();
      return fromSnapshot(async () => {
        const book = await snapshots.book(filter.collection!);
        return pins.needsDirect(book.block, filter.collection) ? undefined : activityFromSnapshot(book.activity);
      }, direct);
    },
  });
}

/** Rows of a group that fill the first screen of an activity table. */
const ENOUGH_ROWS = 10;

/**
 * A collection's activity, or the whole marketplace's, for a table filtered to
 * `active` groups (none: everything). The shared window is short and offers are
 * free to make, so when it holds too few rows of a wanted group, that group is
 * read by its own event signature.
 */
export function useActivityTable(collection: Address | undefined, active: readonly ActivityGroup[]) {
  const client = usePublicClient();
  const base = useMarketActivity({ collection });
  const wanted: readonly ActivityGroup[] = active.length ? active : ["sale", "listing"];
  const missing = base.isPending ? [] : thinGroups(base.data ?? [], wanted, ENOUGH_ROWS);
  const extra = useQueries({
    queries: missing.map((group) => ({
      queryKey: ["market", "activity", collection?.toLowerCase() ?? "all", "group", group],
      enabled: IS_MARKETPLACE_CONFIGURED,
      refetchInterval: pollDirect(30_000),
      refetchOnWindowFocus: true,
      staleTime: 15_000,
      queryFn: () => fetchMarketActivity(client, { collection, group }),
    })),
    combine: (results) => ({
      lists: results.map((r) => r.data),
      isLoading: results.some((r) => r.isLoading),
      isError: results.some((r) => r.isError && !r.data),
      refetch: () => results.forEach((r) => void r.refetch()),
    }),
  });
  const items = useMemo(() => joinActivity([base.data, ...extra.lists]), [base.data, extra.lists]);
  return {
    items,
    isLoading: base.isLoading,
    /** Older rows of a wanted group are still on their way. */
    isLoadingMore: extra.isLoading,
    isError: (base.isError && !base.data) || extra.isError,
    refetch: () => {
      void base.refetch();
      extra.refetch();
    },
  };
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
    // On the chain this walks every sale of the period, a page at a time.
    refetchInterval: pollEvery(30_000, SALES_INTERVAL_SECONDS * 1000, 5),
    staleTime: 15_000,
    queryFn: async (): Promise<MarketSale[]> => {
      // Not pinned to the user's own transactions: re-scanning every sale to
      // move an aggregate a minute sooner is the load snapshots exist to avoid.
      const items = await fromSnapshot<MarketSale[]>(
        async () => salesFromSnapshot(await snapshots.sales(), lookbackSeconds),
        () => fetchMarketSales(client, lookbackSeconds),
      );
      storeSales(cacheKey, items);
      return items;
    },
  });
}

export function useMarketSales(lookbackSeconds: number | null) {
  const client = usePublicClient();
  const cached = useCachedValue<CachedSale[]>(salesCacheKey(lookbackSeconds));
  // One reference per cached entry: the ranking tables are memoized on it.
  const placeholder = useMemo(() => (cached ? deserializeSales(cached.data) : undefined), [cached]);
  return useQuery({
    ...marketSalesQueryOptions(client, lookbackSeconds),
    // Instant paint on repeat visits; the query still revalidates immediately.
    placeholderData: placeholder,
  });
}

/** Rows in the home "Latest activity" feed. */
export const MARKET_FEED_SIZE = 10;

export function activityFeedQueryOptions(client: PublicClient | undefined, feedSize: number) {
  return queryOptions({
    queryKey: ["market", "activity", "feed", feedSize],
    enabled: IS_MARKETPLACE_CONFIGURED,
    refetchInterval: pollEvery(30_000, MARKET_POLL_MS),
    refetchOnWindowFocus: true,
    staleTime: 15_000,
    queryFn: () =>
      fromSnapshot<ActivityItem[]>(
        async () => {
          const market = await marketFor();
          return market && activityFromSnapshot(market.feed).slice(0, feedSize);
        },
        () => fetchActivityFeed(client, feedSize),
      ),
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
    refetchInterval: pollDirect(30_000),
    refetchOnWindowFocus: true,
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
