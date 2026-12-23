"use client";

import type { QueryClient } from "@tanstack/react-query";
import { getPublicClient } from "wagmi/actions";
import { giwaSepolia } from "@/lib/contracts/config";
import { wagmiConfig } from "@/lib/wagmi-config";
import { IS_MARKETPLACE_CONFIGURED } from "./config";
import { marketCollectionsQueryOptions } from "./hooks/collections";
import { MARKET_FEED_SIZE, activityFeedQueryOptions, marketSalesQueryOptions } from "./hooks/activity";
import { collectionListingsQuery, collectionOffersQuery } from "./hooks/orders";
import { marketSnapshotQuery } from "./hooks/snapshot";
import { salesLookback } from "./rankings";
import { SNAPSHOTS_ENABLED } from "./snapshot-client";
import type { MarketCollection } from "./types";

/** Two hovers in a row (mouse + focus) should not fire two scans. */
let lastPrefetchAt = 0;
const PREFETCH_DEBOUNCE_MS = 5_000;

/**
 * Warm the two queries the marketplace table blocks on (the collection list
 * and the 24h sales) when the user shows intent to visit: hovering or focusing
 * the nav link. By the time the click lands the table is usually already
 * cached, so it paints complete instead of skeleton-first.
 *
 * Best-effort: errors are left to the real query, and the debounce keeps a
 * mouse sweeping the nav from starting the scan repeatedly.
 */
export function prefetchMarketplace(queryClient: QueryClient): void {
  if (!IS_MARKETPLACE_CONFIGURED) return;
  const now = Date.now();
  if (now - lastPrefetchAt < PREFETCH_DEBOUNCE_MS) return;
  lastPrefetchAt = now;

  const client = getPublicClient(wagmiConfig, { chainId: giwaSepolia.id });
  if (!client) return;
  void queryClient.prefetchQuery(marketSalesQueryOptions(client, salesLookback("24h")));
  void queryClient.prefetchQuery(activityFeedQueryOptions(client, MARKET_FEED_SIZE));
  if (SNAPSHOTS_ENABLED) {
    // Floors, offers and counts of every collection are in the same file.
    void queryClient.prefetchQuery(marketCollectionsQueryOptions(client));
    void queryClient.prefetchQuery(marketSnapshotQuery);
    return;
  }
  // The floor / top offer / listed columns need every open order of every
  // collection. Start them as soon as the registry answers, so the table is
  // already warm by the time the click lands.
  void queryClient.prefetchQuery(marketCollectionsQueryOptions(client)).then(() => {
    const collections = queryClient.getQueryData<MarketCollection[]>(["market", "collections"]) ?? [];
    for (const collection of collections) {
      if (!collection.enabled) continue;
      void queryClient.prefetchQuery(collectionListingsQuery(client, collection.address));
      void queryClient.prefetchQuery(collectionOffersQuery(client, collection.address));
    }
  });
}
