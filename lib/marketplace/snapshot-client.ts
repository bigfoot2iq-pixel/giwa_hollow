/**
 * Browser side of the marketplace snapshots (contract: ./snapshot.ts).
 *
 * Shared data (registry, order books, stats, sales, activity, points rules)
 * comes from small JSON files on the media domain instead of every visitor
 * reading the chain. market.json is rewritten on every indexer tick, so it is
 * the heartbeat for all the other files, which only change with their data.
 *
 * When the heartbeat is missing or old, calls throw `SnapshotUnavailable` and
 * the hooks read the chain directly, as they did before snapshots existed.
 *
 * Pure apart from the injected fetch/clock (no `@/` imports), so the node test
 * runner can load it directly.
 */
import type { Address, Hex } from "viem";
import {
  MARKET_SNAPSHOT_KEY,
  POINTS_SNAPSHOT_KEY,
  SALES_SNAPSHOT_KEY,
  SNAPSHOT_STALE_SECONDS,
  SNAPSHOT_VERSION,
  bookSnapshotKey,
  type BookSnapshot,
  type ListingRow,
  type MarketSnapshot,
  type OfferRow,
  type PointsSnapshot,
  type SalesBucket,
  type SalesSnapshot,
  type SnapshotActivity,
  type SnapshotCollection,
} from "./snapshot.ts";
import type { ActivityItem, MarketListing, MarketOffer } from "./types";

const MEDIA_BASE = (process.env.NEXT_PUBLIC_MEDIA_URL || "").replace(/\/+$/, "");

/** Build-time switch: off, the app never requests a snapshot. */
export const SNAPSHOTS_ENABLED =
  process.env.NEXT_PUBLIC_MARKET_SNAPSHOTS === "1" && MEDIA_BASE !== "";

/**
 * Several hooks read one file: answers this recent are shared, not refetched.
 * Just under the 30 s the hooks poll at, so their timers cost one request.
 */
const REUSE_MS = 25_000;
const TIMEOUT_MS = 8_000;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 5 * 60_000;
/**
 * Extra time a tab keeps an old snapshot after it goes stale. Random per tab,
 * so an indexer outage does not send every open tab to the RPC at once.
 */
const STALE_GRACE_MAX_SECONDS = 120;

export class SnapshotUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotUnavailable";
  }
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isAddressString = (value: unknown): value is string =>
  typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value);
const isUint = (value: unknown): value is string => typeof value === "string" && /^\d{1,78}$/.test(value);
const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

const isListingRow = (row: unknown): row is ListingRow =>
  Array.isArray(row) &&
  isUint(row[0]) && isUint(row[1]) && isAddressString(row[2]) && isAddressString(row[3]) &&
  isUint(row[4]) && isTime(row[5]) && isTime(row[6]);

const isOfferRow = (row: unknown): row is OfferRow =>
  Array.isArray(row) &&
  isUint(row[0]) && isAddressString(row[1]) && isAddressString(row[2]) && isUint(row[3]) &&
  isTime(row[4]) && isTime(row[5]) && isTime(row[6]);

const ACTIVITY_KINDS = new Set(["sale", "listing", "listing_cancelled", "offer", "collection_offer", "offer_cancelled"]);
const optional = (value: unknown, check: (v: unknown) => boolean) => value === undefined || value === null || check(value);
const isActivity = (row: unknown): row is SnapshotActivity =>
  isObject(row) &&
  ACTIVITY_KINDS.has(row.kind as string) &&
  isAddressString(row.collection) &&
  (row.tokenId === null || isUint(row.tokenId)) &&
  isAddressString(row.from) &&
  optional(row.to, isAddressString) && optional(row.currency, isAddressString) &&
  optional(row.price, isUint) && optional(row.listingId, isUint) && optional(row.offerId, isUint) &&
  typeof row.tx === "string" && row.tx.startsWith("0x") &&
  Number.isSafeInteger(row.block) && Number.isSafeInteger(row.logIndex) && isTime(row.time);

const isBucket = (row: unknown): row is SalesBucket =>
  Array.isArray(row) && isTime(row[0]) && isAddressString(row[1]) && isAddressString(row[2]) && isUint(row[3]) && isTime(row[4]);

const isCollection = (row: unknown): row is SnapshotCollection =>
  isObject(row) &&
  isAddressString(row.address) && typeof row.enabled === "boolean" &&
  isTime(row.royaltyBps) && isAddressString(row.royaltyReceiver) && isTime(row.addedAt) &&
  typeof row.metadata === "string" && isTime(row.listed) &&
  Array.isArray(row.floors) && row.floors.every(isListingRow) &&
  Array.isArray(row.bestOffers) && row.bestOffers.every(isOfferRow) &&
  isTime(row.sales) && isObject(row.volume) &&
  Object.entries(row.volume).every(([currency, amount]) => isAddressString(currency) && isUint(amount)) &&
  optional(row.supply, isTime) && optional(row.owners, isTime);

/**
 * A malformed file is rejected as a whole: showing part of an order book would
 * silently hide listings, while rejecting it falls back to the chain.
 */
function rows<T>(value: unknown, check: (row: unknown) => row is T, what: string): T[] {
  if (!Array.isArray(value) || !value.every(check)) throw new SnapshotUnavailable(`Malformed snapshot: ${what}`);
  return value;
}

function header(value: unknown, withBlock = true): Json {
  if (!isObject(value) || value.v !== SNAPSHOT_VERSION || !isTime(value.generatedAt) || (withBlock && !isTime(value.block))) {
    throw new SnapshotUnavailable("Unsupported snapshot");
  }
  return value;
}

export function parseMarketSnapshot(value: unknown): MarketSnapshot {
  const body = header(value);
  rows(body.collections, isCollection, "collections");
  rows(body.feed, isActivity, "feed");
  return body as unknown as MarketSnapshot;
}

export function parseBookSnapshot(value: unknown, collection: string): BookSnapshot {
  const body = header(value);
  if (typeof body.collection !== "string" || body.collection.toLowerCase() !== collection.toLowerCase()) {
    throw new SnapshotUnavailable("Snapshot is for another collection");
  }
  rows(body.listings, isListingRow, "listings");
  rows(body.offers, isOfferRow, "offers");
  rows(body.activity, isActivity, "activity");
  return body as unknown as BookSnapshot;
}

export function parseSalesSnapshot(value: unknown): SalesSnapshot {
  const body = header(value);
  if (!isObject(body.tiers)) throw new SnapshotUnavailable("Malformed snapshot: tiers");
  for (const tier of ["m2", "m15", "h1", "d1"]) rows(body.tiers[tier], isBucket, tier);
  return body as unknown as SalesSnapshot;
}

export function parsePointsSnapshot(value: unknown): PointsSnapshot {
  const body = header(value, false);
  rows(
    body.scopes,
    (s): s is PointsSnapshot["scopes"][number] => isObject(s) && typeof s.scope === "string" && typeof s.enabled === "boolean" && isTime(s.windowHours),
    "scopes",
  );
  rows(
    body.rules,
    (r): r is PointsSnapshot["rules"][number] =>
      isObject(r) && typeof r.id === "string" && typeof r.scope === "string" && typeof r.activity === "string" && isTime(r.points) && typeof r.enabled === "boolean",
    "rules",
  );
  rows(
    body.leaderboard,
    (r): r is PointsSnapshot["leaderboard"][number] => isObject(r) && isTime(r.rank) && isAddressString(r.wallet) && isTime(r.points),
    "leaderboard",
  );
  if (!isTime(body.total)) throw new SnapshotUnavailable("Malformed snapshot: total");
  return body as unknown as PointsSnapshot;
}

/* -------------------------------------------------------------------------- */
/* Client                                                                     */
/* -------------------------------------------------------------------------- */

export interface SnapshotClientOptions {
  baseUrl: string;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Milliseconds. */
  now?: () => number;
  random?: () => number;
}

interface Slot {
  value?: unknown;
  /** The version `value` was parsed from. */
  etag?: string | null;
  loadedAt: number;
  inflight?: Promise<unknown>;
  failures: number;
  retryAt: number;
}

export function createSnapshotClient(options: SnapshotClientOptions) {
  const request = options.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const base = options.baseUrl.replace(/\/+$/, "");
  const staleAfterMs = (SNAPSHOT_STALE_SECONDS + random() * STALE_GRACE_MAX_SECONDS) * 1000;
  const slots = new Map<string, Slot>();
  /** Local time the heartbeat was last known to be alive. */
  let aliveAt = 0;
  let heartbeat = 0;
  let degraded = false;

  function slotFor(key: string): Slot {
    let slot = slots.get(key);
    if (!slot) {
      slot = { loadedAt: 0, failures: 0, retryAt: 0 };
      slots.set(key, slot);
    }
    return slot;
  }

  /** The file, from the shared answer when recent. On failure, the last good copy if there is one. */
  async function load<T>(key: string, parse: (body: unknown) => T): Promise<T> {
    const slot = slotFor(key);
    if (slot.inflight) return slot.inflight as Promise<T>;
    if (slot.value !== undefined && now() - slot.loadedAt < REUSE_MS) return slot.value as T;
    if (now() < slot.retryAt) {
      if (slot.value !== undefined) return slot.value as T;
      throw new SnapshotUnavailable(`${key} is unavailable`);
    }
    const run = (async () => {
      try {
        const response = await request(`${base}/${key}`, {
          // Revalidate the browser's copy: an unchanged file costs a 304.
          cache: "no-cache",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!response.ok) throw new SnapshotUnavailable(`${key}: HTTP ${response.status}`);
        const etag = response.headers.get("etag");
        let value: T;
        if (etag && etag === slot.etag && slot.value !== undefined) {
          // Unchanged: keep the parsed copy. The same reference also tells the
          // hooks that there is nothing to convert, compare or render again.
          value = slot.value as T;
          void response.body?.cancel().catch(() => undefined);
        } else {
          value = parse(await response.json());
        }
        slot.value = value;
        slot.etag = etag;
        slot.loadedAt = now();
        slot.failures = 0;
        slot.retryAt = 0;
        return value;
      } catch (error) {
        slot.failures += 1;
        const wait = Math.min(RETRY_BASE_MS * 2 ** (slot.failures - 1), RETRY_MAX_MS);
        slot.retryAt = now() + wait * (0.75 + random() * 0.5);
        if (slot.value !== undefined) return slot.value as T;
        throw error instanceof SnapshotUnavailable ? error : new SnapshotUnavailable(`${key}: ${String(error)}`);
      } finally {
        slot.inflight = undefined;
      }
    })();
    slot.inflight = run;
    return run;
  }

  /** market.json, or a throw when it is missing or the indexer has stopped. */
  async function market(): Promise<MarketSnapshot> {
    let snapshot: MarketSnapshot;
    try {
      snapshot = await load(MARKET_SNAPSHOT_KEY, parseMarketSnapshot);
    } catch (error) {
      degraded = true;
      throw error;
    }
    if (snapshot.generatedAt > heartbeat) {
      // First sight trusts the visitor's clock. After that a moving heartbeat
      // proves the indexer is alive even when that clock is wrong.
      aliveAt = heartbeat === 0 ? Math.min(now(), snapshot.generatedAt * 1000) : now();
      heartbeat = snapshot.generatedAt;
    }
    degraded = now() - aliveAt > staleAfterMs;
    if (degraded) throw new SnapshotUnavailable("Snapshots are stale");
    return snapshot;
  }

  return {
    market,
    /**
     * One collection's order book and activity. Requested only when market.json
     * lists the collection: the media domain caches a 404 for hours.
     */
    async book(collection: string): Promise<BookSnapshot> {
      const key = collection.toLowerCase();
      const { collections } = await market();
      if (!collections.some((c) => c.address.toLowerCase() === key)) {
        throw new SnapshotUnavailable("Collection is not in the snapshot yet");
      }
      return load(bookSnapshotKey(key), (body) => parseBookSnapshot(body, key));
    },
    async sales(): Promise<SalesSnapshot> {
      await market();
      return load(SALES_SNAPSHOT_KEY, parseSalesSnapshot);
    },
    async points(): Promise<PointsSnapshot> {
      await market();
      return load(POINTS_SNAPSHOT_KEY, parsePointsSnapshot);
    },
    /** True while readers are on the direct chain path. */
    isDegraded: () => degraded,
  };
}

export type SnapshotClient = ReturnType<typeof createSnapshotClient>;

export const snapshots = createSnapshotClient({ baseUrl: MEDIA_BASE });

/* -------------------------------------------------------------------------- */
/* Read your own writes                                                       */
/* -------------------------------------------------------------------------- */

/** Longest a confirmed transaction keeps its data on the direct path. */
export const PIN_MAX_MS = 90_000;
const PIN_STORAGE_KEY = "ariwa.market.pins.v1";

interface Pin {
  block: number;
  /** Lower-case addresses the transaction touched. */
  scope: string[];
  until: number;
}

type PinStorage = Pick<Storage, "getItem" | "setItem">;

/**
 * Remembers the user's own confirmed transactions. Until a snapshot includes
 * the transaction's block, the data it touched is read from the chain, so a
 * new listing never disappears again right after it was confirmed.
 */
export function createPins(now: () => number = Date.now, storage?: () => PinStorage | null) {
  let pins: Pin[] | null = null;

  function active(): Pin[] {
    if (pins === null) {
      pins = [];
      try {
        const stored: unknown = JSON.parse(storage?.()?.getItem(PIN_STORAGE_KEY) ?? "[]");
        if (Array.isArray(stored)) {
          pins = stored.filter(
            (p): p is Pin => isObject(p) && isTime(p.block) && isTime(p.until) && p.until <= now() + PIN_MAX_MS && Array.isArray(p.scope),
          );
        }
      } catch {
        // Unreadable storage only loses the reload case.
      }
    }
    pins = pins.filter((pin) => pin.until > now());
    return pins;
  }

  return {
    add(block: number, scope: readonly string[]) {
      pins = [...active(), { block, scope: scope.map((s) => s.toLowerCase()), until: now() + PIN_MAX_MS }];
      try {
        storage?.()?.setItem(PIN_STORAGE_KEY, JSON.stringify(pins));
      } catch {
        // Private mode or quota: the pin still holds until a reload.
      }
    },
    /** Must this be read from the chain? Without an address, any pin counts. */
    needsDirect(snapshotBlock: number, address?: string): boolean {
      const key = address?.toLowerCase();
      return active().some((pin) => pin.block > snapshotBlock && (key === undefined || pin.scope.includes(key)));
    },
  };
}

export const pins = createPins(Date.now, () => (typeof window === "undefined" ? null : window.sessionStorage));

/** Every address a receipt's logs mention: the emitters and the indexed address topics. */
export function receiptScope(logs: readonly { address: string; topics: readonly string[] }[]): string[] {
  const out = new Set<string>();
  for (const log of logs) {
    out.add(log.address.toLowerCase());
    for (const topic of log.topics.slice(1)) {
      if (/^0x0{24}[0-9a-f]{40}$/i.test(topic)) out.add(`0x${topic.slice(-40).toLowerCase()}`);
    }
  }
  return [...out];
}

/* -------------------------------------------------------------------------- */
/* Conversion to the app's types                                              */
/* -------------------------------------------------------------------------- */

const seconds = () => Math.floor(Date.now() / 1000);

interface OpenRows {
  collection: string;
  /** The result holds from when it was made until its first row expires. */
  from: number;
  until: number;
  out: unknown[];
}
const openRows = new WeakMap<readonly unknown[], OpenRows>();

/**
 * Convert the rows still open at `now`; the file may be older than an expiry.
 * The same file gives the same array back until a row expires, so polling an
 * unchanged book of a thousand orders does no work.
 */
function convertOpen<Row, Order extends { expiry: number }>(
  collection: string,
  list: readonly Row[],
  now: number,
  convert: (row: Row) => Order,
): Order[] {
  const known = openRows.get(list);
  if (known && known.collection === collection && now >= known.from && now < known.until) return known.out as Order[];
  const out = list.map(convert).filter((order) => order.expiry > now);
  const until = out.reduce((first, order) => Math.min(first, order.expiry), Infinity);
  openRows.set(list, { collection, from: now, until, out });
  return out;
}

export function listingsFromRows(collection: string, list: readonly ListingRow[], now = seconds()): MarketListing[] {
  return convertOpen(
    collection,
    list,
    now,
    ([id, tokenId, seller, currency, price, createdAt, expiry]): MarketListing => ({
      id: BigInt(id),
      tokenId: BigInt(tokenId),
      seller: seller as Address,
      currency: currency as Address,
      price: BigInt(price),
      createdAt,
      expiry,
      collection: collection as Address,
      active: true,
      valid: true,
    }),
  );
}

export function offersFromRows(collection: string, list: readonly OfferRow[], now = seconds()): MarketOffer[] {
  return convertOpen(
    collection,
    list,
    now,
    ([id, bidder, currency, price, quantity, createdAt, expiry]): MarketOffer => ({
      id: BigInt(id),
      bidder: bidder as Address,
      currency: currency as Address,
      price: BigInt(price),
      quantity,
      createdAt,
      expiry,
      collection: collection as Address,
      tokenId: 0n,
      isCollectionOffer: true,
      active: true,
      valid: true,
    }),
  );
}

const convertedActivity = new WeakMap<readonly SnapshotActivity[], ActivityItem[]>();

export function activityFromSnapshot(list: readonly SnapshotActivity[]): ActivityItem[] {
  const known = convertedActivity.get(list);
  if (known) return known;
  const big = (value: string | null | undefined) => (value === undefined || value === null ? undefined : BigInt(value));
  const out = list.map((row): ActivityItem => ({
    key: `${row.tx}:${row.logIndex}`,
    kind: row.kind,
    collection: row.collection as Address,
    tokenId: row.tokenId === null ? null : BigInt(row.tokenId),
    from: row.from as Address,
    to: (row.to ?? undefined) as Address | undefined,
    currency: (row.currency ?? undefined) as Address | undefined,
    price: big(row.price),
    quantity: row.quantity,
    listingId: big(row.listingId),
    offerId: big(row.offerId),
    txHash: row.tx as Hex,
    blockNumber: BigInt(row.block),
    logIndex: row.logIndex,
    timestamp: row.time,
  }));
  convertedActivity.set(list, out);
  return out;
}

/** A sale, or several folded into one bucket (`count`, with the summed price). */
export type MarketSale = ActivityItem & { count?: number };

const HOUR = 3_600;

function bucketsToSales(buckets: readonly SalesBucket[], size: number, generatedAt: number): MarketSale[] {
  return buckets.map(([start, collection, currency, volume, count]) => ({
    key: `bucket:${size}:${start}:${collection}:${currency}`,
    kind: "sale",
    collection: collection as Address,
    tokenId: null,
    currency: currency as Address,
    price: BigInt(volume),
    count,
    txHash: "0x",
    blockNumber: 0n,
    logIndex: 0,
    // The middle of the bucket lands in the right trend bar. The bucket still
    // filling is pulled back: the UI clock ticks once a minute and ignores
    // sales that look newer than it.
    timestamp: Math.max(start, Math.min(start + size / 2, generatedAt - 120)),
  }));
}

/**
 * Sales covering a `salesLookback` tier. The 2-day tier serves the 1h, 6h and
 * 24h periods at once: fine buckets for the last two hours, 15-minute ones
 * before that, split on a 15-minute boundary so no sale counts twice.
 */
export function salesFromSnapshot(snapshot: SalesSnapshot, lookbackSeconds: number | null): MarketSale[] {
  let byLookback = convertedSales.get(snapshot);
  if (!byLookback) convertedSales.set(snapshot, (byLookback = new Map()));
  let sales = byLookback.get(lookbackSeconds);
  if (!sales) byLookback.set(lookbackSeconds, (sales = convertSales(snapshot, lookbackSeconds)));
  return sales;
}

const convertedSales = new WeakMap<SalesSnapshot, Map<number | null, MarketSale[]>>();

function convertSales(snapshot: SalesSnapshot, lookbackSeconds: number | null): MarketSale[] {
  const { tiers, generatedAt } = snapshot;
  let out: MarketSale[];
  if (lookbackSeconds === null) {
    out = bucketsToSales(tiers.d1, 24 * HOUR, generatedAt);
  } else if (lookbackSeconds <= 48 * HOUR) {
    const split = Math.ceil((generatedAt - 2 * HOUR) / 900) * 900;
    out = [
      ...bucketsToSales(tiers.m2.filter(([start]) => start >= split), 150, generatedAt),
      ...bucketsToSales(tiers.m15.filter(([start]) => start < split), 900, generatedAt),
    ];
  } else {
    const from = generatedAt - lookbackSeconds - HOUR;
    out = bucketsToSales(tiers.h1.filter(([start]) => start >= from), HOUR, generatedAt);
  }
  return out.sort((a, b) => b.timestamp - a.timestamp);
}

/* -------------------------------------------------------------------------- */
/* Points leaderboard                                                         */
/* -------------------------------------------------------------------------- */

export interface LeaderboardRow {
  rank: number;
  wallet: string;
  points: number;
}

/**
 * Join leaderboard pages read at different moments (the first 100 rows from
 * points.json, the rest live). A wallet that moved between reads appears once,
 * with its newest row (later pages win), and ranks are renumbered to match.
 */
export function mergeLeaderboard(pages: readonly (readonly LeaderboardRow[])[]): LeaderboardRow[] {
  const byWallet = new Map<string, LeaderboardRow>();
  for (const page of pages) for (const row of page) byWallet.set(row.wallet.toLowerCase(), row);
  return [...byWallet.values()]
    .sort((a, b) => b.points - a.points || a.rank - b.rank)
    .map((row, index) => ({ ...row, rank: index + 1 }));
}
