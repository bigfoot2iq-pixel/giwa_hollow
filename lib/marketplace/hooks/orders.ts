"use client";

import { useMemo } from "react";
import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import type { Address, PublicClient } from "viem";
import { AriwaMarketplaceABI } from "@/lib/contracts/AriwaMarketplaceABI";
import { IS_MARKETPLACE_CONFIGURED, MARKETPLACE_ADDRESS } from "../config";
import { BIGINT_CODEC } from "../cache-codec";
import { sameAddress } from "../format";
import {
  LISTINGS_CACHE,
  OFFERS_CACHE,
  ORDER_CACHE_MAX_AGE_MS,
  cachedListings,
  cachedOffers,
  storeListings,
  storeOffers,
  type ListingsCache,
  type OffersCache,
} from "../orders-cache";
import { useCachedValue } from "../persistence";
import type { MarketCollection, MarketListing, MarketOffer } from "../types";
import { SNAPSHOTS_ENABLED, listingsFromRows, offersFromRows, pins, snapshots } from "../snapshot-client";
import { BOOK_MIN_INTERVAL_SECONDS, type BookSnapshot } from "../snapshot";
import { toEthValue, useAriwaEthRate } from "./collections";
import { fromSnapshot, pollDirect, pollEvery, useMarketSnapshot } from "./snapshot";

const MARKET = MARKETPLACE_ADDRESS as Address;
/**
 * Listings/offers are read a page at a time. A page of 2,000 collapses the
 * whole open book of a normal collection into one RPC call (the busiest one
 * here has ~1,000 listings), instead of six sequential 200-row calls that made
 * the floor column take seconds.
 */
const PAGE = 2_000n;
const MAX_ITEMS = 5_000n;
export const ORDER_REFRESH_MS = 20_000;
/** Shared books: no point asking more often than the indexer writes them. */
const bookPoll = pollEvery(ORDER_REFRESH_MS, BOOK_MIN_INTERVAL_SECONDS * 1000);
/** Per-wallet and per-token orders, which only the chain has. */
const directPoll = pollDirect(ORDER_REFRESH_MS);
/** Persisting a huge book costs more than it saves on the next visit. */
const MAX_CACHED_ROWS = 2_000;

/** A collection's book, or undefined when it predates the user's own transaction. */
async function bookFor(collection: Address): Promise<BookSnapshot | undefined> {
  const book = await snapshots.book(collection);
  return pins.needsDirect(book.block, collection) ? undefined : book;
}

type RawListing = {
  seller: Address;
  expiry: bigint;
  active: boolean;
  collection: Address;
  createdAt: bigint;
  currency: Address;
  tokenId: bigint;
  price: bigint;
};

type RawOffer = {
  bidder: Address;
  expiry: bigint;
  active: boolean;
  isCollectionOffer: boolean;
  collection: Address;
  quantity: number;
  createdAt: bigint;
  currency: Address;
  tokenId: bigint;
  price: bigint;
};

export function toListing(id: bigint, raw: RawListing, valid: boolean): MarketListing {
  return {
    id,
    seller: raw.seller,
    expiry: Number(raw.expiry),
    active: raw.active,
    collection: raw.collection,
    createdAt: Number(raw.createdAt),
    currency: raw.currency,
    tokenId: raw.tokenId,
    price: raw.price,
    valid,
  };
}

export function toOffer(id: bigint, raw: RawOffer, valid: boolean): MarketOffer {
  return {
    id,
    bidder: raw.bidder,
    expiry: Number(raw.expiry),
    active: raw.active,
    isCollectionOffer: raw.isCollectionOffer,
    collection: raw.collection,
    quantity: Number(raw.quantity),
    createdAt: Number(raw.createdAt),
    currency: raw.currency,
    tokenId: raw.tokenId,
    price: raw.price,
    valid,
  };
}

type PagedFn =
  | "getCollectionListings"
  | "getSellerListings"
  | "getCollectionOffers"
  | "getBidderOffers";

async function readAllPages<T>(
  client: PublicClient,
  functionName: PagedFn,
  key: Address,
  map: (id: bigint, raw: never, valid: boolean) => T,
): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0n; offset < MAX_ITEMS; offset += PAGE) {
    const [ids, rows, valid, total] = (await client.readContract({
      address: MARKET,
      abi: AriwaMarketplaceABI,
      functionName,
      args: [key, offset, PAGE],
    })) as unknown as readonly [readonly bigint[], readonly never[], readonly boolean[], bigint];
    ids.forEach((id, index) => out.push(map(id, rows[index], valid[index])));
    if (ids.length === 0 || offset + PAGE >= total) break;
  }
  return out;
}

/** Floor price per currency and the lowest listing by ETH value. */
export function summarizeListings(listings: MarketListing[], ethPerAriwa: bigint | undefined) {
  const floorByCurrency = new Map<string, bigint>();
  let floor: { listing: MarketListing; ethValue: bigint } | undefined;
  for (const listing of listings) {
    if (!listing.valid) continue;
    const key = listing.currency.toLowerCase();
    const current = floorByCurrency.get(key);
    if (current === undefined || listing.price < current) floorByCurrency.set(key, listing.price);
    const ethValue = toEthValue(listing.price, listing.currency, ethPerAriwa);
    if (ethValue !== undefined && (!floor || ethValue < floor.ethValue)) floor = { listing, ethValue };
  }
  return { floorByCurrency, floor };
}

export function collectionListingsQuery(
  client: PublicClient | undefined,
  collection: Address | undefined,
  placeholder?: MarketListing[],
  options?: { enabled?: boolean },
) {
  return queryOptions({
    queryKey: ["market", "listings", "collection", collection?.toLowerCase()],
    enabled:
      (options?.enabled ?? true) &&
      IS_MARKETPLACE_CONFIGURED &&
      Boolean(client && collection),
    refetchInterval: bookPoll,
    staleTime: 10_000,
    placeholderData: placeholder,
    queryFn: async () => {
      const all = await fromSnapshot(
        async () => {
          const book = await bookFor(collection!);
          return book && listingsFromRows(collection!, book.listings);
        },
        () => readAllPages(client!, "getCollectionListings", collection!, toListing as never) as Promise<MarketListing[]>,
      );
      if (!SNAPSHOTS_ENABLED || all.length <= MAX_CACHED_ROWS) storeListings(collection!, all);
      return all;
    },
  });
}

/** All open listings of a collection, keyed by token id. */
export function useCollectionListings(
  collection: Address | undefined,
  options?: { enabled?: boolean },
) {
  const client = usePublicClient();
  const ethPerAriwa = useAriwaEthRate();
  const cached = useCachedValue<ListingsCache>(LISTINGS_CACHE, ORDER_CACHE_MAX_AGE_MS, BIGINT_CODEC);
  // Not the whole result: React Query returns a new object on every render, so
  // memoizing on it would redo all of this, and every card, each time.
  const { data, isLoading, isError } = useQuery(
    collectionListingsQuery(client, collection, cachedListings(cached?.data, collection), options),
  );

  const book = useMemo(() => {
    const all = data ?? [];
    const valid = all.filter((listing) => listing.valid);
    const byToken = new Map<string, MarketListing>();
    for (const listing of valid) byToken.set(listing.tokenId.toString(), listing);
    return { listings: valid, byToken };
  }, [data]);
  const summary = useMemo(() => summarizeListings(book.listings, ethPerAriwa), [book, ethPerAriwa]);
  return { ...book, ...summary, ethPerAriwa, isLoading, isError };
}

/** A seller's listings (including stale ones, flagged by `valid`). */
export function useSellerListings(
  seller: Address | undefined,
  options?: { enabled?: boolean },
) {
  const client = usePublicClient();
  return useQuery({
    queryKey: ["market", "listings", "seller", seller?.toLowerCase()],
    enabled:
      (options?.enabled ?? true) &&
      IS_MARKETPLACE_CONFIGURED &&
      Boolean(client && seller),
    refetchInterval: directPoll,
    staleTime: 10_000,
    queryFn: () => readAllPages(client!, "getSellerListings", seller!, toListing as never) as Promise<MarketListing[]>,
  });
}

/**
 * Active listing of one token (or null). `buying` re-reads it often, to notice
 * a sale to somebody else while the checkout is open. A listing's price never
 * changes: editing one replaces it.
 */
export function useTokenListing(collection: Address | undefined, tokenId: bigint | undefined, buying = false) {
  const client = usePublicClient();
  return useQuery({
    queryKey: ["market", "listings", "token", collection?.toLowerCase(), tokenId?.toString()],
    enabled: IS_MARKETPLACE_CONFIGURED && Boolean(client && collection) && tokenId !== undefined,
    refetchInterval: buying ? ORDER_REFRESH_MS : directPoll,
    refetchOnWindowFocus: true,
    staleTime: 10_000,
    queryFn: async () => {
      const id = (await client!.readContract({
        address: MARKET,
        abi: AriwaMarketplaceABI,
        functionName: "tokenListing",
        args: [collection!, tokenId!],
      })) as bigint;
      if (id === 0n) return null;
      const [raw, valid] = (await client!.readContract({
        address: MARKET,
        abi: AriwaMarketplaceABI,
        functionName: "getListing",
        args: [id],
      })) as unknown as readonly [RawListing, boolean];
      return toListing(id, raw, valid);
    },
  });
}

export function collectionOffersQuery(
  client: PublicClient | undefined,
  collection: Address | undefined,
  placeholder?: MarketOffer[],
  options?: { enabled?: boolean },
) {
  return queryOptions({
    queryKey: ["market", "offers", "collection", collection?.toLowerCase()],
    enabled: (options?.enabled ?? true) && IS_MARKETPLACE_CONFIGURED && Boolean(client && collection),
    refetchInterval: bookPoll,
    staleTime: 10_000,
    placeholderData: placeholder,
    queryFn: async () => {
      const all = await fromSnapshot(
        async () => {
          const book = await bookFor(collection!);
          return book && offersFromRows(collection!, book.offers);
        },
        () => readAllPages(client!, "getCollectionOffers", collection!, toOffer as never) as Promise<MarketOffer[]>,
      );
      if (!SNAPSHOTS_ENABLED || all.length <= MAX_CACHED_ROWS) storeOffers(collection!, all);
      return all;
    },
  });
}

/** Collection-wide offers, best first. */
export function useCollectionOffers(collection: Address | undefined) {
  const client = usePublicClient();
  const ethPerAriwa = useAriwaEthRate();
  const cached = useCachedValue<OffersCache>(OFFERS_CACHE, ORDER_CACHE_MAX_AGE_MS, BIGINT_CODEC);
  const { data, isLoading, isError } = useQuery(
    collectionOffersQuery(client, collection, cachedOffers(cached?.data, collection)),
  );
  const offers = useOpenOffers(data, ethPerAriwa);
  return { offers, best: offers[0] as MarketOffer | undefined, isLoading, isError };
}

/** The offers that can be accepted, best first. */
function useOpenOffers(data: MarketOffer[] | undefined, ethPerAriwa: bigint | undefined) {
  return useMemo(() => sortOffers((data ?? []).filter((offer) => offer.valid), ethPerAriwa), [data, ethPerAriwa]);
}

export interface CollectionOrderSummary {
  /** Buyable listings right now. */
  listed: number;
  /** Lowest listing by ETH value, ARIWA listings included. */
  floor?: { listing: MarketListing; ethValue: bigint };
  /** Best collection-wide offer. */
  bestOffer?: MarketOffer;
  /** The best offer in wei; undefined when its currency has no rate. */
  bestOfferEth?: bigint;
  listingsLoading: boolean;
  offersLoading: boolean;
}

/**
 * Floor, listed count and best offer for several collections at once, in the
 * same order. They come from market.json, one file for the whole table. A
 * collection the snapshot cannot answer for reads its full book instead,
 * sharing the cache with useCollectionListings/useCollectionOffers.
 */
export function useCollectionsOrderSummaries(collections: Address[]): CollectionOrderSummary[] {
  const client = usePublicClient();
  const ethPerAriwa = useAriwaEthRate();
  const cachedListingsMap = useCachedValue<ListingsCache>(LISTINGS_CACHE, ORDER_CACHE_MAX_AGE_MS, BIGINT_CODEC);
  const cachedOffersMap = useCachedValue<OffersCache>(OFFERS_CACHE, ORDER_CACHE_MAX_AGE_MS, BIGINT_CODEC);
  const market = useMarketSnapshot();
  const fromMarket = useMemo(
    () => new Map((market?.collections ?? []).map((c) => [c.address.toLowerCase(), c])),
    [market],
  );
  // Null: read the full book. Undefined: the snapshot is still loading.
  const summaries = collections.map((address) => {
    if (market === undefined) return undefined;
    const summary = fromMarket.get(address.toLowerCase());
    return market && summary && !pins.needsDirect(market.block, address) ? summary : null;
  });
  const listings = useQueries({
    queries: collections.map((c, i) =>
      collectionListingsQuery(client, c, cachedListings(cachedListingsMap?.data, c), { enabled: summaries[i] === null }),
    ),
  });
  const offers = useQueries({
    queries: collections.map((c, i) =>
      collectionOffersQuery(client, c, cachedOffers(cachedOffersMap?.data, c), { enabled: summaries[i] === null }),
    ),
  });
  return collections.map((address, i) => {
    const summary = summaries[i];
    if (summary !== null) {
      const best = summary && sortOffers(offersFromRows(address, summary.bestOffers), ethPerAriwa)[0];
      return {
        listed: summary?.listed ?? 0,
        floor: summary && summarizeListings(listingsFromRows(address, summary.floors), ethPerAriwa).floor,
        bestOffer: best,
        bestOfferEth: best ? toEthValue(best.price, best.currency, ethPerAriwa) : undefined,
        listingsLoading: summary === undefined,
        offersLoading: summary === undefined,
      };
    }
    const valid = (listings[i]?.data ?? []).filter((listing) => listing.valid);
    const best = sortOffers((offers[i]?.data ?? []).filter((offer) => offer.valid), ethPerAriwa)[0];
    return {
      listed: valid.length,
      floor: summarizeListings(valid, ethPerAriwa).floor,
      bestOffer: best,
      bestOfferEth: best ? toEthValue(best.price, best.currency, ethPerAriwa) : undefined,
      listingsLoading: listings[i]?.isLoading ?? true,
      offersLoading: offers[i]?.isLoading ?? true,
    };
  });
}

/** useCollectionsOrderSummaries for one collection. */
export function useCollectionOrderSummary(collection: Address): CollectionOrderSummary {
  return useCollectionsOrderSummaries([collection])[0];
}

/** Item offers on one token, best first. */
export function useTokenOffers(collection: Address | undefined, tokenId: bigint | undefined) {
  const client = usePublicClient();
  const ethPerAriwa = useAriwaEthRate();
  const { data, isLoading, isError } = useQuery({
    queryKey: ["market", "offers", "token", collection?.toLowerCase(), tokenId?.toString()],
    enabled: IS_MARKETPLACE_CONFIGURED && Boolean(client && collection) && tokenId !== undefined,
    refetchInterval: directPoll,
    refetchOnWindowFocus: true,
    staleTime: 10_000,
    queryFn: async () => {
      const [ids, rows, valid] = (await client!.readContract({
        address: MARKET,
        abi: AriwaMarketplaceABI,
        functionName: "getTokenOffers",
        args: [collection!, tokenId!],
      })) as unknown as readonly [readonly bigint[], readonly RawOffer[], readonly boolean[]];
      return ids.map((id, index) => toOffer(id, rows[index], valid[index]));
    },
  });
  const offers = useOpenOffers(data, ethPerAriwa);
  return { offers, best: offers[0] as MarketOffer | undefined, isLoading, isError };
}

/** Offers an account has made (open ones, including expired-but-unrefunded). */
export function useBidderOffers(
  bidder: Address | undefined,
  options?: { enabled?: boolean },
) {
  const client = usePublicClient();
  return useQuery({
    queryKey: ["market", "offers", "bidder", bidder?.toLowerCase()],
    enabled:
      (options?.enabled ?? true) &&
      IS_MARKETPLACE_CONFIGURED &&
      Boolean(client && bidder),
    refetchInterval: directPoll,
    staleTime: 10_000,
    queryFn: () => readAllPages(client!, "getBidderOffers", bidder!, toOffer as never) as Promise<MarketOffer[]>,
  });
}

export interface ReceivedOffer {
  offer: MarketOffer;
  collection: MarketCollection;
  /** Set for item offers. A collection offer can be filled with any held token. */
  tokenId?: bigint;
}

type Holding = { collection: MarketCollection; tokenId: bigint };
const TOKEN_OFFER_BATCH = 100;

/**
 * Offers an account can accept: item offers on tokens it holds (one multicall
 * per 100 tokens) and collection offers on collections it holds (shared with
 * useCollectionOffers' cache). The account's own offers are left out.
 * Best first.
 */
export function useOffersReceived(
  account: Address | undefined,
  holdings: Holding[] | undefined,
  options?: { enabled?: boolean },
) {
  const client = usePublicClient();
  const ethPerAriwa = useAriwaEthRate();
  const enabled = options?.enabled ?? true;
  const held = useMemo(() => {
    const map = new Map<string, MarketCollection>();
    (holdings ?? []).forEach((h) => map.set(h.collection.address.toLowerCase(), h.collection));
    return [...map.values()];
  }, [holdings]);
  const tokenKey = useMemo(
    () => (holdings ?? []).map((h) => `${h.collection.address.toLowerCase()}:${h.tokenId}`).join(","),
    [holdings],
  );

  const collectionQueries = useQueries({
    queries: enabled ? held.map((c) => collectionOffersQuery(client, c.address)) : [],
  });
  const tokenQuery = useQuery({
    queryKey: ["market", "offers", "held-tokens", tokenKey],
    enabled: enabled && IS_MARKETPLACE_CONFIGURED && Boolean(client && tokenKey),
    refetchInterval: directPoll,
    staleTime: 10_000,
    queryFn: async () => {
      const list = holdings!;
      const out: MarketOffer[] = [];
      for (let from = 0; from < list.length; from += TOKEN_OFFER_BATCH) {
        const chunk = list.slice(from, from + TOKEN_OFFER_BATCH);
        const results = await client!.multicall({
          allowFailure: false,
          contracts: chunk.map((h) => ({
            address: MARKET,
            abi: AriwaMarketplaceABI,
            functionName: "getTokenOffers" as const,
            args: [h.collection.address, h.tokenId] as const,
          })),
        });
        for (const result of results) {
          const [ids, rows, valid] = result as unknown as readonly [readonly bigint[], readonly RawOffer[], readonly boolean[]];
          ids.forEach((id, index) => out.push(toOffer(id, rows[index], valid[index])));
        }
      }
      return out;
    },
  });

  const byAddress = new Map(held.map((c) => [c.address.toLowerCase(), c]));
  const open = (offer: MarketOffer) => offer.valid && !sameAddress(offer.bidder, account);
  const rows: ReceivedOffer[] = [];
  collectionQueries.forEach((query, index) => {
    (query.data ?? []).filter(open).forEach((offer) => rows.push({ offer, collection: held[index] }));
  });
  (tokenQuery.data ?? []).filter(open).forEach((offer) => {
    const collection = byAddress.get(offer.collection.toLowerCase());
    if (collection) rows.push({ offer, collection, tokenId: offer.tokenId });
  });
  const value = (row: ReceivedOffer) => toEthValue(row.offer.price, row.offer.currency, ethPerAriwa) ?? 0n;
  rows.sort((a, b) => {
    const av = value(a);
    const bv = value(b);
    if (av !== bv) return av > bv ? -1 : 1;
    return a.offer.createdAt - b.offer.createdAt;
  });

  return {
    rows,
    isLoading: tokenQuery.isLoading || collectionQueries.some((q) => q.isLoading),
    isError: tokenQuery.isError || collectionQueries.some((q) => q.isError),
    fetched:
      enabled &&
      (tokenKey ? tokenQuery.isFetched : true) &&
      collectionQueries.every((q) => q.isFetched),
  };
}

export function sortOffers(offers: MarketOffer[], ethPerAriwa: bigint | undefined) {
  return [...offers].sort((a, b) => {
    const av = toEthValue(a.price, a.currency, ethPerAriwa) ?? 0n;
    const bv = toEthValue(b.price, b.currency, ethPerAriwa) ?? 0n;
    if (av !== bv) return av > bv ? -1 : 1;
    return a.createdAt - b.createdAt;
  });
}

/** ETH owed to an account after a refused payout. */
export function usePendingProceeds(account: Address | undefined) {
  const client = usePublicClient();
  return useQuery({
    queryKey: ["market", "pending", account?.toLowerCase()],
    enabled: IS_MARKETPLACE_CONFIGURED && Boolean(client && account),
    refetchInterval: 60_000,
    staleTime: 15_000,
    queryFn: async () =>
      (await client!.readContract({
        address: MARKET,
        abi: AriwaMarketplaceABI,
        functionName: "pendingNative",
        args: [account!],
      })) as bigint,
  });
}
