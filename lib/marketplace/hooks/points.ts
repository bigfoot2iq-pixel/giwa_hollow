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
import { SNAPSHOTS_ENABLED, mergeLeaderboard, snapshots } from "../snapshot-client";
import { POINTS_INTERVAL_SECONDS, type PointsSnapshot } from "../snapshot";
import { fromSnapshot } from "./snapshot";

/**
 * Every points request that is not a snapshot runs the Worker, whose free plan
 * allows 100k requests a day, so wallets poll at the indexer's points cadence.
 * React Query does not poll in background tabs.
 */
const POINTS_REFRESH_MS = SNAPSHOTS_ENABLED ? POINTS_INTERVAL_SECONDS * 1000 : 30_000;

async function fetchPoints(wallet: string): Promise<PointsApiResponse> {
  const params = new URLSearchParams({
    wallet,
    // The indexer feeds the ledger; without it, page views trigger the sync.
    sync: SNAPSHOTS_ENABLED ? "0" : "1",
  });
  const response = await fetch(`/api/marketplace/points?${params.toString()}`, {
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `Could not load points (HTTP ${response.status})`);
  }
  return body as PointsApiResponse;
}

/** points.json, unless the database has not been set up (the API explains that). */
async function pointsSnapshot(): Promise<PointsSnapshot | undefined> {
  const points = await snapshots.points();
  return points.scopes.length > 0 ? points : undefined;
}

function loadPointsConfig(): Promise<PointsApiResponse> {
  return fromSnapshot<PointsApiResponse>(async () => {
    const points = await pointsSnapshot();
    if (!points) return undefined;
    return {
      scopes: points.scopes as PointsApiResponse["scopes"],
      rules: points.rules as PointsApiResponse["rules"],
      wallet: null,
      events: [],
    };
  }, fetchPointsConfig);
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
    staleTime: SNAPSHOTS_ENABLED ? POINTS_REFRESH_MS : 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
    queryFn: loadPointsConfig,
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
    queryKey: ["market", "points", "wallet", normalized ?? "none"],
    enabled: Boolean(normalized) && IS_MARKETPLACE_CONFIGURED,
    staleTime: POINTS_REFRESH_MS,
    refetchInterval: POINTS_REFRESH_MS,
    refetchOnWindowFocus: true,
    retry: 1,
    queryFn: () => fetchPoints(normalized!),
  });
}

const LEADERBOARD_PAGE_SIZE = 20;
/** Pages points.json covers (its 100 best wallets). */
const SNAPSHOT_PAGES = 5;

/**
 * One leaderboard page. The first five come from points.json. The sixth is
 * read live as rows 81-120: a wallet that crossed rank 100 since the snapshot
 * is then in the overlap instead of missing from both. mergeLeaderboard drops
 * the duplicates.
 */
function loadLeaderboardPage(page: number): Promise<PointLeaderboardResponse> {
  if (!SNAPSHOTS_ENABLED) return fetchPointsLeaderboard(page);
  if (page <= SNAPSHOT_PAGES) {
    return fromSnapshot(async () => {
      const points = await pointsSnapshot();
      if (!points) return undefined;
      const end = page * LEADERBOARD_PAGE_SIZE;
      return {
        data: points.leaderboard.slice(end - LEADERBOARD_PAGE_SIZE, end),
        total: points.total,
        page,
        limit: LEADERBOARD_PAGE_SIZE,
        hasMore: end < points.total,
      };
    }, () => fetchPointsLeaderboard(page));
  }
  if (page === SNAPSHOT_PAGES + 1) {
    return fetchPointsLeaderboard(3, 2 * LEADERBOARD_PAGE_SIZE).then((overlap) => ({ ...overlap, page }));
  }
  return fetchPointsLeaderboard(page);
}

async function fetchPointsLeaderboard(page: number, limit = LEADERBOARD_PAGE_SIZE): Promise<PointLeaderboardResponse> {
  const params = new URLSearchParams({
    page: String(page),
    limit: String(limit),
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
    staleTime: SNAPSHOTS_ENABLED ? POINTS_REFRESH_MS : 20_000,
    refetchInterval: enabled ? POINTS_REFRESH_MS : false,
    refetchOnWindowFocus: true,
    retry: 1,
    initialPageParam: 1,
    queryFn: ({ pageParam }) => loadLeaderboardPage(pageParam),
    getNextPageParam: (last) => (last.hasMore ? last.page + 1 : undefined),
  });

  const pages = query.data?.pages;
  const entries = SNAPSHOTS_ENABLED
    ? mergeLeaderboard(pages?.map((page) => page.data) ?? [])
    : pages?.flatMap((page) => page.data) ?? [];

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
