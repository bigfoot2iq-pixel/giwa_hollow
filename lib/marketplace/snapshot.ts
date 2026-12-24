/**
 * Contract between the marketplace indexer (lib/market-indexer, a Durable
 * Object) and its readers (lib/marketplace/hooks).
 *
 * The indexer reads the chain once for everybody and publishes small JSON
 * files to the public media bucket. Browsers read them from the bucket's
 * custom domain, which does not run the Worker, so traffic neither uses the
 * Workers free-plan request allowance nor reaches the RPC or the explorer.
 *
 * Conventions: addresses are lower case, wei amounts and uint256 ids are
 * decimal strings, times are unix seconds.
 *
 * Pure (no `@/` imports): loaded by the Worker, the app and the node tests.
 */

export const SNAPSHOT_VERSION = 1;
export const SNAPSHOT_PREFIX = "market/v1/";

/** Always rewritten every tick, so `generatedAt` doubles as the heartbeat. */
export const MARKET_SNAPSHOT_KEY = `${SNAPSHOT_PREFIX}market.json`;
export const SALES_SNAPSHOT_KEY = `${SNAPSHOT_PREFIX}sales.json`;
export const POINTS_SNAPSHOT_KEY = `${SNAPSHOT_PREFIX}points.json`;
export const bookSnapshotKey = (collection: string) =>
  `${SNAPSHOT_PREFIX}book/${collection.toLowerCase()}.json`;

/** Indexer cadence (seconds). R2 allows 1M free writes a month. */
export const TICK_SECONDS = 20;
export const BOOK_MIN_INTERVAL_SECONDS = 30;
export const SALES_INTERVAL_SECONDS = 60;
export const POINTS_INTERVAL_SECONDS = 300;
/** Readers fall back to direct chain reads when market.json is older. */
export const SNAPSHOT_STALE_SECONDS = 180;

export interface SnapshotHeader {
  v: typeof SNAPSHOT_VERSION;
  generatedAt: number;
  /** Last block included. */
  block: number;
}

/** [id, tokenId, seller, currency, price, createdAt, expiry]. Buyable when indexed; readers must still drop expired rows. */
export type ListingRow = [string, string, string, string, string, number, number];
/** [id, bidder, currency, pricePerItem, quantity, createdAt, expiry]. Collection-wide offers only. */
export type OfferRow = [string, string, string, string, number, number, number];

export interface SnapshotActivity {
  kind:
    | "sale"
    | "listing"
    | "listing_cancelled"
    | "offer"
    | "collection_offer"
    | "offer_cancelled";
  collection: string;
  /** null for collection-wide offers. */
  tokenId: string | null;
  from: string;
  to?: string;
  currency?: string;
  price?: string;
  quantity?: number;
  listingId?: string;
  offerId?: string;
  tx: string;
  block: number;
  logIndex: number;
  time: number;
}

export interface SnapshotCollection {
  address: string;
  enabled: boolean;
  royaltyBps: number;
  royaltyReceiver: string;
  addedAt: number;
  /** Raw on-chain metadata string; readers use parseCollectionMetadata. */
  metadata: string;
  /** Buyable, unexpired listings. */
  listed: number;
  /** Cheapest listing per currency. */
  floors: ListingRow[];
  /** Highest collection-wide offer per currency. */
  bestOffers: OfferRow[];
  /** Lifetime totals, equal to the contract's salesCount / volume. */
  sales: number;
  volume: Record<string, string>;
  supply?: number;
  owners?: number;
}

export interface MarketSnapshot extends SnapshotHeader {
  /** In the registry's own order. */
  collections: SnapshotCollection[];
  /** Newest sales and listings, newest first (30). */
  feed: SnapshotActivity[];
}

export interface BookSnapshot extends SnapshotHeader {
  collection: string;
  /** Every open listing: no 5,000 cap. */
  listings: ListingRow[];
  offers: OfferRow[];
  /** Newest first: the latest 30 sales, 30 listing and 30 offer events. */
  activity: SnapshotActivity[];
}

/** [bucketStart, collection, currency, volume, sales]. Empty buckets are omitted. */
export type SalesBucket = [number, string, string, string, number];

/**
 * Sales pre-aggregated at the resolution each ranking period's 24 trend bars
 * need, covering the period and the one before it. bucketStart is a multiple
 * of the bucket size.
 */
export interface SalesSnapshot extends SnapshotHeader {
  tiers: {
    /** 150 s buckets, last 2h: the 1h period. */
    m2: SalesBucket[];
    /** 900 s buckets, last 48h: 6h and 24h. */
    m15: SalesBucket[];
    /** 3,600 s buckets, last 60 days: 7d and 30d. */
    h1: SalesBucket[];
    /** 86,400 s buckets, everything: "all". */
    d1: SalesBucket[];
  };
}

/** Points rules and the top of the leaderboard, copied from the database. */
export interface PointsSnapshot {
  v: typeof SNAPSHOT_VERSION;
  generatedAt: number;
  scopes: { scope: string; enabled: boolean; windowHours: number; updatedAt: string | null }[];
  rules: {
    id: string;
    scope: string;
    activity: string;
    points: number;
    enabled: boolean;
    createdAt: string | null;
    updatedAt: string | null;
  }[];
  /** Best 100 wallets. */
  leaderboard: { rank: number; wallet: string; points: number }[];
  /** Wallets with points in total. */
  total: number;
}

/**
 * Operation (lib/db/points.ts) that takes a chronological batch (at most 500) of
 * raw events. The database applies rules, intervals and totals. Idempotent by
 * event_key, so a retried batch is safe. Returns the number of awards.
 */
export const POINTS_INGEST_RPC = "marketplace_points_ingest";

/**
 * Offers and listings cost next to nothing to make and cancel, so they earn
 * points only after staying open this long, or once they are accepted or sold.
 */
export const POINTS_HOLD_SECONDS = 3_600;
/** An offer below this share of the cheapest listing in its currency earns nothing. */
export const POINTS_MIN_OFFER_PERCENT = 10;

/** One element of the operation's `events` argument. */
export interface PointsIngestEvent {
  /** `${txHash}:${logIndex}:${activity}`, as pointEventKey builds it. */
  event_key: string;
  scope: "ariwa" | "other";
  activity: string;
  /** Wallet that earns the points, lower case. */
  wallet: string;
  collection: string;
  token_id: string | null;
  tx_hash: string;
  block_number: number;
  /** Unix seconds. */
  timestamp: number;
}
