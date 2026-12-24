/**
 * The indexer's order-book state and how events change it. Pure: no storage,
 * network or clock.
 *
 * Open orders of a collection are kept as ready-made JSON fragments (the same
 * text the book file contains), one per line. Loading, saving and publishing a
 * 5,000-listing book is then mostly splitting and joining strings.
 */
import type { ListingRow, OfferRow, SalesBucket, SnapshotActivity } from "../marketplace/snapshot.ts";
import { newestPerGroup } from "../marketplace/activity-groups.ts";
import type { MarketEvent } from "./decode.ts";
import type { HeldAwards } from "./points.ts";

/** Kept per group (sales, listings, offers), so cheap offers cannot push out the sales. */
export const ACTIVITY_ROWS = 30;
export const FEED_ROWS = 30;

export interface Listing {
  /** JSON text of its ListingRow. */
  line: string;
  id: string;
  tokenId: string;
  seller: string;
  currency: string;
  price: string;
  expiry: number;
  /** The contract said nobody can buy it: the seller moved the token or revoked approval. */
  hidden: boolean;
}

export interface Offer {
  line: string;
  id: string;
  currency: string;
  price: string;
  quantity: number;
  expiry: number;
}

/** Everything about one collection that changes with its events. */
export interface Book {
  listings: Map<string, Listing>;
  /** Open listing by token id. The contract allows one per token. */
  byToken: Map<string, string>;
  /** Collection-wide offers. Item offers appear in no snapshot. */
  offers: Map<string, Offer>;
  /** JSON text of each SnapshotActivity, newest first. */
  activity: string[];
}

/** Per-collection part of the always-loaded state. */
export interface CollectionMeta {
  address: string;
  enabled: boolean;
  royaltyBps: number;
  royaltyReceiver: string;
  addedAt: number;
  metadata: string;
  sales: number;
  volume: Record<string, string>;
  supply?: number;
  owners?: number;
  /* Derived from the book by summarize(). */
  listed: number;
  floors: ListingRow[];
  bestOffers: OfferRow[];
  /** When the next open order expires (0: none). */
  nextExpiry: number;
  /** The book changed since its file was last written. */
  dirty: boolean;
  /** When its file was last written (0: never). */
  bookAt: number;
}

export type PendingSale = [time: number, collection: string, currency: string, price: string];

/** Raise to make the indexer drop its saved state and replay the chain. */
export const STATE_VERSION = 2;

export interface Meta {
  v: number;
  /** Last block applied. */
  cursor: number;
  /** Block range of the next backfill request. */
  chunk: number;
  /** Backfill finished and every listing checked: publishing is allowed. */
  live: boolean;
  /** The one-off check of every listing after the backfill was queued. */
  checked: boolean;
  collections: CollectionMeta[];
  currencies: Record<string, boolean>;
  feed: SnapshotActivity[];
  /** Sales not yet folded into the sales partitions. */
  pendingSales: PendingSale[];
  salesDirty: boolean;
  /** Listing ids to verify on-chain, by collection. */
  recheck: Record<string, string[]>;
  outboxSeq: number;
  /** Position of the slow reconcile and stats rotations. */
  rotation: { stats: number; reconcile: number; offset: number };
  /** Unix seconds each periodic job last ran. */
  ran: { market: number; sales: number; flush: number; points: number; stats: number; reconcile: number };
  /** Point events waiting to be sent. */
  outbox: number;
  /** Offers and listings that must stay open longer to earn points. Missing in older saved state. */
  held?: HeldAwards;
  day: number;
  /** R2 writes and storage rows written on `day`. */
  puts: number;
  rows: number;
}

export function createMeta(deployBlock: number, chunk: number): Meta {
  return {
    v: STATE_VERSION,
    cursor: deployBlock - 1,
    chunk,
    live: false,
    checked: false,
    collections: [],
    currencies: {},
    feed: [],
    pendingSales: [],
    salesDirty: true,
    recheck: {},
    outboxSeq: 0,
    rotation: { stats: 0, reconcile: 0, offset: 0 },
    outbox: 0,
    ran: { market: 0, sales: 0, flush: 0, points: 0, stats: 0, reconcile: 0 },
    day: 0,
    puts: 0,
    rows: 0,
  };
}

/* ---- Orders as text ------------------------------------------------------ */

export function makeListing(row: ListingRow, hidden = false): Listing {
  return {
    line: JSON.stringify(row),
    id: row[0],
    tokenId: row[1],
    seller: row[2],
    currency: row[3],
    price: row[4],
    expiry: row[6],
    hidden,
  };
}

export function makeOffer(row: OfferRow): Offer {
  return { line: JSON.stringify(row), id: row[0], currency: row[2], price: row[3], quantity: row[4], expiry: row[6] };
}

/** No field of these rows contains a comma or an escape, so splitting is safe. */
function parseListing(text: string): Listing {
  const hidden = text[0] === "!";
  const line = hidden ? text.slice(1) : text;
  const f = line.split(",");
  return {
    line,
    id: f[0].slice(2, -1),
    tokenId: f[1].slice(1, -1),
    seller: f[2].slice(1, -1),
    currency: f[3].slice(1, -1),
    price: f[4].slice(1, -1),
    expiry: Number(f[6].slice(0, -1)),
    hidden,
  };
}

export const emptyBook = (): Book => ({ listings: new Map(), byToken: new Map(), offers: new Map(), activity: [] });

const SECTION = "\n\n";

export function serializeBook(book: Book): string {
  const listings: string[] = [];
  for (const l of book.listings.values()) listings.push(l.hidden ? `!${l.line}` : l.line);
  const offers: string[] = [];
  for (const o of book.offers.values()) offers.push(o.line);
  return [listings.join("\n"), offers.join("\n"), book.activity.join("\n")].join(SECTION);
}

export function parseBook(text: string | undefined): Book {
  const book = emptyBook();
  if (!text) return book;
  // Fixed layout: an empty section leaves its separators in place.
  const first = text.startsWith(SECTION) ? 0 : text.indexOf(SECTION);
  const second = text.startsWith(SECTION, first + 2) ? first + 2 : text.indexOf(SECTION, first + 2);
  if (first > 0) {
    for (const line of text.slice(0, first).split("\n")) {
      const listing = parseListing(line);
      book.listings.set(listing.id, listing);
      book.byToken.set(listing.tokenId, listing.id);
    }
  }
  if (second > first + 2) {
    for (const line of text.slice(first + 2, second).split("\n")) {
      const offer = makeOffer(JSON.parse(line) as OfferRow);
      book.offers.set(offer.id, offer);
    }
  }
  if (text.length > second + 2) book.activity = text.slice(second + 2).split("\n");
  return book;
}

export function addListing(book: Book, listing: Listing): void {
  const previous = book.byToken.get(listing.tokenId);
  if (previous !== undefined && previous !== listing.id) book.listings.delete(previous);
  book.listings.set(listing.id, listing);
  book.byToken.set(listing.tokenId, listing.id);
}

export function removeListing(book: Book, id: string): boolean {
  const listing = book.listings.get(id);
  if (!listing) return false;
  book.listings.delete(id);
  if (book.byToken.get(listing.tokenId) === id) book.byToken.delete(listing.tokenId);
  return true;
}

/* ---- Applying events ----------------------------------------------------- */

export interface State {
  meta: Meta;
  /** The book of a registered collection, loaded on demand. */
  book(address: string): Book;
}

export interface Applied {
  /** Collections whose book text changed and must be saved. */
  changed: Set<string>;
}

export const findCollection = (meta: Meta, address: string) => meta.collections.find((c) => c.address === address);

function queueRecheck(meta: Meta, collection: string, id: string): void {
  const queue = (meta.recheck[collection] ??= []);
  if (!queue.includes(id)) queue.push(id);
}

/** Verify every open listing of a collection (optionally one currency's). */
export function recheckAll(state: State, address: string, currency?: string): void {
  const ids: string[] = [];
  for (const l of state.book(address).listings.values()) if (!currency || l.currency === currency) ids.push(l.id);
  const queued = state.meta.recheck[address];
  if (ids.length || queued) state.meta.recheck[address] = [...new Set([...(queued ?? []), ...ids])];
}

/** toActivity writes `kind` first, so it can be read without parsing the row. */
const activityKind = (line: string) => line.slice(9, line.indexOf('"', 9));

function toActivity(event: MarketEvent): SnapshotActivity | null {
  const at = { tx: event.tx, block: event.block, logIndex: event.logIndex, time: event.time };
  switch (event.type) {
    case "listed":
      return {
        kind: "listing", collection: event.collection, tokenId: event.tokenId, from: event.seller,
        currency: event.currency, price: event.price, listingId: event.id, ...at,
      };
    case "listingCancelled":
      return { kind: "listing_cancelled", collection: event.collection, tokenId: event.tokenId, from: event.seller, listingId: event.id, ...at };
    case "offerMade":
      return {
        kind: event.tokenId === null ? "collection_offer" : "offer", collection: event.collection, tokenId: event.tokenId,
        from: event.bidder, currency: event.currency, price: event.price, quantity: event.quantity, offerId: event.id, ...at,
      };
    case "offerCancelled":
      return { kind: "offer_cancelled", collection: event.collection, tokenId: event.tokenId, from: event.bidder, offerId: event.id, ...at };
    case "sale":
      return {
        kind: "sale", collection: event.collection, tokenId: event.tokenId, from: event.seller, to: event.buyer,
        currency: event.currency, price: event.price, listingId: event.listingId, offerId: event.offerId, ...at,
      };
    default:
      return null;
  }
}

/**
 * Apply events in chain order. The caller applies each block range exactly
 * once: it saves the result and the new cursor in one transaction.
 */
export function applyEvents(state: State, events: readonly MarketEvent[], marketplace: string): Applied {
  const { meta } = state;
  const changed = new Set<string>();
  const activity = new Map<string, SnapshotActivity[]>();
  const feed: SnapshotActivity[] = [];

  for (const event of events) {
    const item = toActivity(event);
    if (item && findCollection(meta, item.collection)) {
      const list = activity.get(item.collection);
      if (list) list.push(item);
      else activity.set(item.collection, [item]);
      if (item.kind === "sale" || item.kind === "listing") feed.push(item);
    }

    switch (event.type) {
      case "listed": {
        if (!findCollection(meta, event.collection)) break;
        addListing(
          state.book(event.collection),
          makeListing([event.id, event.tokenId, event.seller, event.currency, event.price, event.time, event.expiry]),
        );
        break;
      }
      case "listingCancelled":
        if (findCollection(meta, event.collection)) removeListing(state.book(event.collection), event.id);
        break;
      case "offerMade": {
        if (event.tokenId !== null || !findCollection(meta, event.collection)) break;
        const row: OfferRow = [event.id, event.bidder, event.currency, event.price, event.quantity, event.time, event.expiry];
        state.book(event.collection).offers.set(event.id, makeOffer(row));
        break;
      }
      case "offerCancelled":
        if (findCollection(meta, event.collection)) state.book(event.collection).offers.delete(event.id);
        break;
      case "sale": {
        const collection = findCollection(meta, event.collection);
        if (!collection) break;
        const book = state.book(event.collection);
        // A direct purchase closes the listing without a cancel event.
        if (event.listingId !== "0") removeListing(book, event.listingId);
        if (event.offerId !== "0") {
          // Filling a collection offer uses up one item; the last one closes it silently.
          const offer = book.offers.get(event.offerId);
          if (offer && offer.quantity <= 1) book.offers.delete(offer.id);
          else if (offer) {
            const row = JSON.parse(offer.line) as OfferRow;
            row[4] -= 1;
            book.offers.set(offer.id, makeOffer(row));
          }
        }
        collection.sales += 1;
        collection.volume[event.currency] = (BigInt(collection.volume[event.currency] ?? "0") + BigInt(event.price)).toString();
        meta.pendingSales.push([event.time, event.collection, event.currency, event.price]);
        break;
      }
      case "collectionAdded":
        if (!findCollection(meta, event.collection)) {
          meta.collections.push({
            address: event.collection, enabled: true, royaltyBps: event.royaltyBps, royaltyReceiver: event.royaltyReceiver,
            addedAt: event.time, metadata: event.metadata, sales: 0, volume: {}, listed: 0, floors: [], bestOffers: [],
            nextExpiry: 0, dirty: true, bookAt: 0,
          });
          changed.add(event.collection);
        }
        break;
      case "collectionUpdated": {
        const collection = findCollection(meta, event.collection);
        if (!collection) break;
        const reopened = event.enabled && !collection.enabled;
        const toggled = event.enabled !== collection.enabled;
        collection.enabled = event.enabled;
        collection.royaltyBps = event.royaltyBps;
        collection.royaltyReceiver = event.royaltyReceiver;
        collection.metadata = event.metadata;
        if (toggled) changed.add(event.collection);
        if (reopened) recheckAll(state, event.collection);
        break;
      }
      case "currencyUpdated":
        if (Boolean(meta.currencies[event.currency]) !== event.allowed) {
          meta.currencies[event.currency] = event.allowed;
          for (const c of meta.collections) {
            changed.add(c.address);
            if (event.allowed) recheckAll(state, c.address, event.currency);
          }
        }
        break;
      case "transfer":
      case "approval": {
        // Only the contract knows whether the listing survived; ask it later.
        if (!findCollection(meta, event.collection)) break;
        const id = state.book(event.collection).byToken.get(event.tokenId);
        if (id !== undefined) queueRecheck(meta, event.collection, id);
        break;
      }
      case "approvalForAll":
        if (event.operator !== marketplace || !findCollection(meta, event.collection)) break;
        for (const l of state.book(event.collection).listings.values()) {
          if (l.seller === event.owner) queueRecheck(meta, event.collection, l.id);
        }
        break;
      case "tokenBuy":
      case "tokenSell":
        break;
    }
  }

  // Every order-book change comes from an event that is also an activity row.
  for (const [address, items] of activity) {
    const book = state.book(address);
    const newest = newestPerGroup(items.reverse(), (entry) => entry.kind, ACTIVITY_ROWS).map((entry) => JSON.stringify(entry));
    book.activity = newestPerGroup([...newest, ...book.activity], activityKind, ACTIVITY_ROWS);
    changed.add(address);
  }
  if (feed.length) meta.feed = [...feed.slice(-FEED_ROWS).reverse(), ...meta.feed].slice(0, FEED_ROWS);
  return { changed };
}

/* ---- Summary ------------------------------------------------------------- */

/** Compare two non-negative decimal strings without BigInt. */
export const compareDecimal = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

export const isVisible = (l: Listing, now: number) => !l.hidden && l.expiry > now;

/**
 * Drop expired orders (they can never trade again) and recompute the numbers
 * market.json shows. Returns whether any order was dropped.
 */
export function summarize(meta: Meta, collection: CollectionMeta, book: Book, now: number): boolean {
  let dropped = false;
  let next = 0;
  let listed = 0;
  const floors = new Map<string, Listing>();
  const best = new Map<string, Offer>();

  for (const l of book.listings.values()) {
    if (l.expiry <= now) {
      removeListing(book, l.id);
      dropped = true;
      continue;
    }
    if (!next || l.expiry < next) next = l.expiry;
    if (l.hidden || !collection.enabled || !meta.currencies[l.currency]) continue;
    listed++;
    const floor = floors.get(l.currency);
    if (!floor || compareDecimal(l.price, floor.price) < 0) floors.set(l.currency, l);
  }
  for (const o of book.offers.values()) {
    if (o.expiry <= now) {
      book.offers.delete(o.id);
      dropped = true;
      continue;
    }
    if (!next || o.expiry < next) next = o.expiry;
    if (!collection.enabled || !meta.currencies[o.currency]) continue;
    const top = best.get(o.currency);
    if (!top || compareDecimal(o.price, top.price) > 0) best.set(o.currency, o);
  }

  collection.listed = listed;
  collection.floors = [...floors.values()].map((l) => JSON.parse(l.line) as ListingRow);
  collection.bestOffers = [...best.values()].map((o) => JSON.parse(o.line) as OfferRow);
  collection.nextExpiry = next;
  return dropped;
}

/* ---- Sales buckets ------------------------------------------------------- */

export interface SalesTier {
  id: "m2" | "m15" | "h1" | "d1";
  bucket: number;
  /** Seconds of history kept (null: all). */
  keep: number | null;
  /** Seconds of buckets stored in one row, so an update rewrites little. */
  partition: number;
}

const DAY = 86_400;
export const SALES_TIERS: readonly SalesTier[] = [
  { id: "m2", bucket: 150, keep: 2 * 3600, partition: 3600 },
  { id: "m15", bucket: 900, keep: 2 * DAY, partition: DAY },
  { id: "h1", bucket: 3600, keep: 60 * DAY, partition: DAY },
  { id: "d1", bucket: DAY, keep: null, partition: 90 * DAY },
];

export const partitionKey = (tier: SalesTier, start: number) => `s:${tier.id}:${String(start).padStart(12, "0")}`;

/** Oldest partition start still needed. */
export function oldestPartition(tier: SalesTier, now: number): number {
  return tier.keep === null ? 0 : Math.floor((now - tier.keep) / tier.partition) * tier.partition;
}

/** Add sales to the partitions they belong to. Values are JSON SalesBucket texts, one per line. */
export function foldSales(sales: readonly PendingSale[], now: number, read: (key: string) => string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const tier of SALES_TIERS) {
    const oldest = oldestPartition(tier, now);
    const partitions = new Map<number, Map<string, SalesBucket>>();
    for (const [time, collection, currency, price] of sales) {
      const partition = Math.floor(time / tier.partition) * tier.partition;
      if (partition < oldest) continue;
      let buckets = partitions.get(partition);
      if (!buckets) {
        buckets = new Map();
        for (const line of (read(partitionKey(tier, partition)) ?? "").split("\n")) {
          if (!line) continue;
          const b = JSON.parse(line) as SalesBucket;
          buckets.set(`${b[0]}${b[1]}${b[2]}`, b);
        }
        partitions.set(partition, buckets);
      }
      const start = Math.floor(time / tier.bucket) * tier.bucket;
      const key = `${start}${collection}${currency}`;
      const bucket = buckets.get(key);
      if (bucket) {
        bucket[3] = (BigInt(bucket[3]) + BigInt(price)).toString();
        bucket[4] += 1;
      } else buckets.set(key, [start, collection, currency, price, 1]);
    }
    for (const [partition, buckets] of partitions) {
      out.set(partitionKey(tier, partition), [...buckets.values()].map((b) => JSON.stringify(b)).join("\n"));
    }
  }
  return out;
}
