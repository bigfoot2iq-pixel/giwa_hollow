import type { Address } from "viem";
import { BIGINT_CODEC } from "./cache-codec";
import { readCache, writeCache } from "./persistence";
import type { MarketListing, MarketOffer } from "./types";

/**
 * Persisted order books for the collection tables.
 *
 * Floor, "Listed" and "Top offer" need every open listing/offer of a
 * collection, which the contract only exposes as a paged array. A repeat visit
 * can paint them from the last read while the chain is re-read, exactly like
 * the 24h volume cache. One key holds every collection's rows so the home table
 * and the collections table can share it with a single subscription.
 */

export const LISTINGS_CACHE = "ariwa.market.listings.v1";
export const OFFERS_CACHE = "ariwa.market.offers.v1";

/**
 * How long a cached order book may be painted before the live read replaces
 * it. The read starts immediately; this only decides whether a returning
 * visitor sees the previous floor or a skeleton while it runs. A day keeps the
 * column instant for normal return visits without hiding a change for long.
 */
export const ORDER_CACHE_MAX_AGE_MS = 24 * 60 * 60_000;

/** Lower-case collection address -> its open listings. */
export type ListingsCache = Record<string, MarketListing[]>;
/** Lower-case collection address -> its open offers. */
export type OffersCache = Record<string, MarketOffer[]>;

export function cachedListings(
  cache: ListingsCache | undefined,
  collection: Address | undefined,
): MarketListing[] | undefined {
  if (!cache || !collection) return undefined;
  return cache[collection.toLowerCase()];
}

export function cachedOffers(
  cache: OffersCache | undefined,
  collection: Address | undefined,
): MarketOffer[] | undefined {
  if (!cache || !collection) return undefined;
  return cache[collection.toLowerCase()];
}

/** Cheap structural check so an unchanged refetch does not rewrite the cache. */
function sameListings(a: readonly MarketListing[], b: readonly MarketListing[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].id !== b[i].id ||
      a[i].price !== b[i].price ||
      a[i].tokenId !== b[i].tokenId ||
      a[i].valid !== b[i].valid
    ) {
      return false;
    }
  }
  return true;
}

function sameOffers(a: readonly MarketOffer[], b: readonly MarketOffer[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].price !== b[i].price || a[i].valid !== b[i].valid) return false;
  }
  return true;
}

/** Merge one collection's listings into the cached map (read-modify-write). */
export function storeListings(collection: Address, listings: MarketListing[]): void {
  const key = collection.toLowerCase();
  const current = readCache<ListingsCache>(LISTINGS_CACHE, undefined, BIGINT_CODEC)?.data ?? {};
  if (current[key] && sameListings(current[key], listings)) return;
  writeCache(LISTINGS_CACHE, { ...current, [key]: listings }, BIGINT_CODEC);
}

/** Merge one collection's offers into the cached map (read-modify-write). */
export function storeOffers(collection: Address, offers: MarketOffer[]): void {
  const key = collection.toLowerCase();
  const current = readCache<OffersCache>(OFFERS_CACHE, undefined, BIGINT_CODEC)?.data ?? {};
  if (current[key] && sameOffers(current[key], offers)) return;
  writeCache(OFFERS_CACHE, { ...current, [key]: offers }, BIGINT_CODEC);
}
