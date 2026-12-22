"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { IS_MARKETPLACE_CONFIGURED, isAriwaCollection } from "../config";
import {
  findPointRule,
  type PointActivity,
  type PointLeaderboardResponse,
  type PointsApiResponse,
  type PointScope,
} from "../points";

async function fetchPoints(wallet: string): Promise<PointsApiResponse> {
  const params = new URLSearchParams({ wallet, sync: "1" });
  const response = await fetch(`/api/marketplace/points?${params.toString()}`, {
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `Could not load points (HTTP ${response.status})`);
  }
  return body as PointsApiResponse;
}

async function fetchPointsConfig(): Promise<PointsApiResponse> {
  const response = await fetch("/api/marketplace/points?sync=0", {
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `Could not load points rules (HTTP ${response.status})`);
  }
  return body as PointsApiResponse;
}

/**
 * Public points pools and activity rules. Shared by activity reward hints and
 * the /points guide; React Query dedupes the request across every mounted
 * component.
 */
export function usePointsConfig() {
  return useQuery({
    queryKey: ["market", "points", "config"],
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
    queryFn: fetchPointsConfig,
  });
}

/** Which points pool a collection's activity belongs to. */
export function pointScopeForCollection(collection: {
  address: string;
  slug: string;
}): PointScope {
  return isAriwaCollection(collection) ? "ariwa" : "other";
}

/**
 * Live points award for one activity in one pool. Returns null points while
 * loading, when the rule is paused/missing, or when the pool is disabled.
 */
export function usePointReward(
  scope: PointScope,
  activity: PointActivity,
) {
  const query = usePointsConfig();
  const data = query.data;
  const rule = data?.rules ? findPointRule(data.rules, scope, activity) : undefined;
  const scopeConfig = data?.scopes?.find((entry) => entry.scope === scope);
  const open = scopeConfig ? scopeConfig.enabled : true;
  return {
    points: open && rule ? rule.points : null,
    scopeConfig,
    activity,
    scope,
    isLoading: query.isLoading,
    isError: query.isError,
    setupRequired: Boolean(data?.setupRequired),
  };
}

/**
 * A wallet's combined marketplace points. The server answers from the stored
 * ledger immediately and refreshes awards in the background, so cached points
 * paint at once on repeat visits while the next poll picks up new awards.
 *
 * The query key starts with "market", so useTxFlow's post-transaction refresh
 * invalidates it automatically.
 */
export function useMarketplacePoints(wallet?: string | null) {
  const normalized = wallet?.toLowerCase();
  return useQuery({
    queryKey: ["market", "points", normalized ?? "none"],
    enabled: Boolean(normalized) && IS_MARKETPLACE_CONFIGURED,
    staleTime: 30_000,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    retry: 1,
    queryFn: () => fetchPoints(normalized!),
  });
}

const LEADERBOARD_PAGE_SIZE = 20;

async function fetchPointsLeaderboard(page: number): Promise<PointLeaderboardResponse> {
  const params = new URLSearchParams({
    page: String(page),
    limit: String(LEADERBOARD_PAGE_SIZE),
  });
  const response = await fetch(`/api/marketplace/points/leaderboard?${params.toString()}`, {
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `Could not load the points leaderboard (HTTP ${response.status})`);
  }
  return body as PointLeaderboardResponse;
}

/** Paged leaderboard of wallets ranked by their combined points total. */
export function usePointsLeaderboard(enabled = true) {
  const query = useInfiniteQuery({
    queryKey: ["market", "points", "leaderboard"],
    enabled,
    staleTime: 20_000,
    refetchInterval: enabled ? 30_000 : false,
    refetchOnWindowFocus: true,
    retry: 1,
    initialPageParam: 1,
    queryFn: ({ pageParam }) => fetchPointsLeaderboard(pageParam),
    getNextPageParam: (last) => (last.hasMore ? last.page + 1 : undefined),
  });

  const pages = query.data?.pages;
  const entries = pages?.flatMap((page) => page.data) ?? [];

  return {
    entries,
    total: pages?.[0]?.total ?? 0,
    setupRequired: pages?.[0]?.setupRequired ?? false,
    isLoading: query.isLoading,
    isRefreshing: query.isFetching && !query.isLoading && !query.isFetchingNextPage,
    isLoadingMore: query.isFetchingNextPage,
    error: query.error ? query.error.message : null,
    hasMore: Boolean(query.hasNextPage),
    loadMore: () => void query.fetchNextPage(),
    refresh: () => void query.refetch(),
    isEmpty: !query.isLoading && !query.isError && entries.length === 0,
  };
}
