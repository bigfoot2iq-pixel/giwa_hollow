"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { usePublicClient, useReadContracts } from "wagmi";
import { getAddress, type Address, type PublicClient } from "viem";
import { AriwaMarketplaceABI } from "@/lib/contracts/AriwaMarketplaceABI";
import { AriwaSwapPoolABI } from "@/lib/contracts/AriwaSwapPoolABI";
import { IS_SWAP_POOL_CONFIGURED, SWAP_POOL_ADDRESS } from "@/lib/contracts/config";
import { ERC20_ABI } from "../abis";
import {
  ARIWA_TOKEN_ADDRESS,
  IS_MARKETPLACE_CONFIGURED,
  MARKETPLACE_ADDRESS,
  NATIVE_CURRENCY,
} from "../config";
import { parseCollectionMetadata } from "../metadata";
import { useCachedValue, writeCache } from "../persistence";
import { fromSnapshot, marketFor, pollDirect, pollEvery } from "./snapshot";
import type { CurrencyInfo, MarketCollection } from "../types";

const MARKET = MARKETPLACE_ADDRESS as Address;

type RawCollection = {
  enabled: boolean;
  royaltyBps: number;
  royaltyReceiver: Address;
  addedAt: bigint;
  metadata: string;
};

export function toCollection(address: Address, raw: RawCollection): MarketCollection {
  const meta = parseCollectionMetadata(raw.metadata, address);
  return {
    address,
    enabled: raw.enabled,
    royaltyBps: Number(raw.royaltyBps),
    royaltyReceiver: raw.royaltyReceiver,
    addedAt: Number(raw.addedAt),
    meta,
    slug: meta.slug,
  };
}

/** Every launched collection with its parsed website metadata. */
export async function fetchMarketCollections(client: PublicClient): Promise<MarketCollection[]> {
  const [addresses, data] = (await client.readContract({
    address: MARKET,
    abi: AriwaMarketplaceABI,
    functionName: "getCollections",
  })) as readonly [readonly Address[], readonly RawCollection[]];
  return withUniqueSlugs(addresses.map((address, index) => toCollection(address, data[index])));
}

function withUniqueSlugs(collections: MarketCollection[]): MarketCollection[] {
  const seen = new Set<string>();
  return collections.map((collection) => {
    // Two collections claiming one slug: the later one falls back to its
    // address so both stay reachable.
    if (seen.has(collection.slug)) {
      collection.slug = collection.address.toLowerCase();
      collection.meta = { ...collection.meta, slug: collection.slug };
    }
    seen.add(collection.slug);
    return collection;
  });
}

/** The registry from the shared snapshot, or undefined when it must be read live. */
async function snapshotCollections(): Promise<MarketCollection[] | undefined> {
  const market = await marketFor();
  if (!market) return undefined;
  return withUniqueSlugs(
    market.collections.map((c) =>
      toCollection(getAddress(c.address), {
        enabled: c.enabled,
        royaltyBps: c.royaltyBps,
        royaltyReceiver: c.royaltyReceiver as Address,
        addedAt: BigInt(c.addedAt),
        metadata: c.metadata,
      }),
    ),
  );
}

const COLLECTIONS_CACHE = "ariwa.market.collections.v1";
/** Keep the registry usable for a day so return visits never start from a skeleton. */
const COLLECTIONS_CACHE_MAX_AGE_MS = 24 * 60 * 60_000;

/**
 * The collection list, shared by the page, the hover prefetch and the
 * persisted cache. The last result is written to localStorage so the table's
 * rows paint instantly on a reload while the registry is re-read.
 */
export function marketCollectionsQueryOptions(client: PublicClient | undefined) {
  return queryOptions({
    queryKey: ["market", "collections"],
    enabled: IS_MARKETPLACE_CONFIGURED && Boolean(client),
    staleTime: 60_000,
    refetchInterval: pollEvery(120_000, 120_000),
    queryFn: async () => {
      const collections = await fromSnapshot(snapshotCollections, () => fetchMarketCollections(client!));
      writeCache(COLLECTIONS_CACHE, collections);
      return collections;
    },
  });
}

export function useMarketCollections() {
  const client = usePublicClient();
  const cached = useCachedValue<MarketCollection[]>(COLLECTIONS_CACHE, COLLECTIONS_CACHE_MAX_AGE_MS);
  return useQuery({
    ...marketCollectionsQueryOptions(client),
    placeholderData: cached?.data,
  });
}

/** Resolve a URL segment (slug or address) to a launched collection. */
export function useMarketCollection(param: string | undefined) {
  const query = useMarketCollections();
  const collection = useMemo(() => {
    if (!param || !query.data) return undefined;
    const key = decodeURIComponent(param).toLowerCase();
    return query.data.find((c) => c.slug === key || c.address.toLowerCase() === key) ?? null;
  }, [param, query.data]);
  // A cached list may predate a collection that was just added: keep showing
  // the loading state until the live registry answers, rather than flashing
  // "not found" for a collection that does exist.
  const awaitingLive = query.isPlaceholderData && collection === null && !query.isError;
  return { ...query, collection, isLoading: query.isLoading || awaitingLive };
}

/** Marketplace-wide settings for fee breakdowns and the admin console. */
export function useMarketSettings() {
  const result = useReadContracts({
    allowFailure: false,
    contracts: [
      { address: MARKET, abi: AriwaMarketplaceABI, functionName: "feeBps" },
      { address: MARKET, abi: AriwaMarketplaceABI, functionName: "feeRecipient" },
      { address: MARKET, abi: AriwaMarketplaceABI, functionName: "owner" },
      { address: MARKET, abi: AriwaMarketplaceABI, functionName: "paused" },
      { address: MARKET, abi: AriwaMarketplaceABI, functionName: "getCurrencies" },
    ],
    // Fees and currencies change a few times a year; the admin's own changes
    // refresh them at once (useTxFlow).
    query: { enabled: IS_MARKETPLACE_CONFIGURED, staleTime: 5 * 60_000, refetchInterval: 10 * 60_000 },
  });
  const data = result.data as
    | readonly [number, Address, Address, boolean, readonly Address[]]
    | undefined;
  return {
    ...result,
    feeBps: data ? Number(data[0]) : undefined,
    feeRecipient: data?.[1],
    owner: data?.[2],
    paused: data?.[3],
    currencyAddresses: data?.[4],
  };
}

const KNOWN: Record<string, CurrencyInfo> = {
  [NATIVE_CURRENCY.toLowerCase()]: {
    address: NATIVE_CURRENCY,
    symbol: "ETH",
    name: "Ether",
    decimals: 18,
    native: true,
  },
  ...(ARIWA_TOKEN_ADDRESS
    ? {
        [ARIWA_TOKEN_ADDRESS.toLowerCase()]: {
          address: ARIWA_TOKEN_ADDRESS,
          symbol: "ARIWA",
          name: "ARIWA",
          decimals: 18,
          native: false,
        },
      }
    : {}),
};

/**
 * Accepted payment currencies. ETH and ARIWA are known up front; any other
 * ERC-20 the admin allows is described from its own contract.
 */
export function useCurrencies() {
  const { currencyAddresses } = useMarketSettings();
  // Memoized so the registry Map keeps its identity between renders (cards
  // are memoized on it).
  const unknown = useMemo(
    () => (currencyAddresses ?? []).filter((address) => !KNOWN[address.toLowerCase()]),
    [currencyAddresses],
  );

  const extra = useReadContracts({
    allowFailure: true,
    contracts: unknown.flatMap((address) => [
      { address, abi: ERC20_ABI, functionName: "symbol" } as const,
      { address, abi: ERC20_ABI, functionName: "decimals" } as const,
    ]),
    query: { enabled: unknown.length > 0, staleTime: Infinity },
  });

  return useMemo(() => {
    const registry = new Map<string, CurrencyInfo>(Object.entries(KNOWN));
    unknown.forEach((address, index) => {
      const symbol = extra.data?.[index * 2]?.result as string | undefined;
      const decimals = extra.data?.[index * 2 + 1]?.result as number | undefined;
      registry.set(address.toLowerCase(), {
        address,
        symbol: symbol || "TOKEN",
        name: symbol || "Token",
        decimals: decimals ?? 18,
        native: false,
      });
    });
    const accepted = (currencyAddresses ?? [NATIVE_CURRENCY, ...(ARIWA_TOKEN_ADDRESS ? [ARIWA_TOKEN_ADDRESS] : [])])
      .map((address) => registry.get(address.toLowerCase()))
      .filter((info): info is CurrencyInfo => Boolean(info));
    return { registry, accepted };
  }, [currencyAddresses, extra.data, unknown]);
}

/** Look up a currency, falling back to an 18-decimal unknown token. */
export function currencyOf(registry: Map<string, CurrencyInfo>, address: Address | undefined): CurrencyInfo {
  if (!address) return KNOWN[NATIVE_CURRENCY.toLowerCase()];
  return (
    registry.get(address.toLowerCase()) ??
    KNOWN[address.toLowerCase()] ?? {
      address,
      symbol: "TOKEN",
      name: "Token",
      decimals: 18,
      native: false,
    }
  );
}

export function knownCurrency(address: Address | undefined): CurrencyInfo {
  return currencyOf(new Map(), address);
}

const ARIWA_RATE_CACHE = "ariwa.market.ariwaRate.v1";

/**
 * ETH per 1 ARIWA from the live AMM pool, so ARIWA prices can be compared
 * with ETH prices (floor, sorting, "≈ ETH" hints). A minute of staleness is
 * fine for display. The last rate is cached so ARIWA volumes do not flash
 * "—" while the pool read is in flight on a repeat visit.
 */
export function useAriwaEthRate() {
  const result = useReadContracts({
    allowFailure: true,
    contracts: [
      {
        address: SWAP_POOL_ADDRESS as Address,
        abi: AriwaSwapPoolABI,
        functionName: "getPoolState",
      },
    ],
    query: { enabled: IS_SWAP_POOL_CONFIGURED, staleTime: 60_000, refetchInterval: pollDirect(60_000) },
  });
  const state = result.data?.[0]?.result as readonly [bigint, bigint, bigint, bigint] | undefined;
  const live = state && state[1] > 0n ? (state[0] * 10n ** 18n) / state[1] : undefined;
  const cached = useCachedValue<string>(ARIWA_RATE_CACHE);

  useEffect(() => {
    if (live !== undefined) writeCache(ARIWA_RATE_CACHE, live.toString());
  }, [live]);

  if (live !== undefined) return live;
  if (cached) {
    try {
      return BigInt(cached.data);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Convert a price to wei for comparisons. Undefined when no rate is known. */
export function toEthValue(price: bigint, currency: Address, ethPerAriwa: bigint | undefined): bigint | undefined {
  if (currency.toLowerCase() === NATIVE_CURRENCY.toLowerCase()) return price;
  if (ARIWA_TOKEN_ADDRESS && currency.toLowerCase() === ARIWA_TOKEN_ADDRESS.toLowerCase() && ethPerAriwa) {
    return (price * ethPerAriwa) / 10n ** 18n;
  }
  return undefined;
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** One timer per interval, however many rows show a relative time. */
function createClock(intervalMs: number) {
  let now = nowSeconds();
  let timer: number | undefined;
  const listeners = new Set<() => void>();
  return {
    read() {
      // Nobody was listening, so nothing kept it up to date.
      if (listeners.size === 0 && nowSeconds() - now >= intervalMs / 1000) now = nowSeconds();
      return now;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      timer ??= window.setInterval(() => {
        now = nowSeconds();
        listeners.forEach((notify) => notify());
      }, intervalMs);
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        window.clearInterval(timer);
        timer = undefined;
      };
    },
  };
}

const clocks = new Map<number, ReturnType<typeof createClock>>();

/**
 * Current time in seconds, refreshed on an interval. Rendering with a clock
 * read from a store keeps components pure (expiry labels, "expired" badges).
 */
export function useNow(intervalMs = 30_000) {
  let clock = clocks.get(intervalMs);
  if (!clock) clocks.set(intervalMs, (clock = createClock(intervalMs)));
  return useSyncExternalStore(clock.subscribe, clock.read, clock.read);
}
