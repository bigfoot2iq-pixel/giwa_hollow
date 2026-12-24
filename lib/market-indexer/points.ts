/**
 * Maps chain events to the raw point events the database scores. Mirrors
 * syncMarketplacePoints (lib/marketplace/points-server.ts), except that offers
 * and listings are awarded here only. Pure.
 */
import { POINTS_HOLD_SECONDS, POINTS_MIN_OFFER_PERCENT, type PointsIngestEvent } from "../marketplace/snapshot.ts";
import type { MarketEvent } from "./decode.ts";

const ZERO = `0x${"0".repeat(40)}`;

export interface PointsConfig {
  /** ARIWA's own collection. */
  launchpad?: string;
  ariwaToken?: string;
  swapPool?: string;
}

function pointEvent(
  event: MarketEvent, activity: string, wallet: string, collection: string, tokenId: string | null, config: PointsConfig, ariwa = false,
): PointsIngestEvent {
  return {
    event_key: `${event.tx}:${event.logIndex}:${activity}`,
    scope: ariwa || collection === config.launchpad ? "ariwa" : "other",
    activity,
    wallet,
    collection,
    token_id: tokenId,
    tx_hash: event.tx,
    block_number: event.block,
    timestamp: event.time,
  };
}

/** Expects whole blocks, so a sale and its settlement transfer arrive together. */
export function pointsEvents(events: readonly MarketEvent[], config: PointsConfig, since: number): PointsIngestEvent[] {
  const saleTxs = new Set<string>();
  for (const event of events) if (event.type === "sale") saleTxs.add(event.tx);

  const out: PointsIngestEvent[] = [];
  const add = (event: MarketEvent, activity: string, wallet: string, collection: string, tokenId: string | null, ariwa = false) => {
    if (wallet === ZERO) return;
    out.push(pointEvent(event, activity, wallet, collection, tokenId, config, ariwa));
  };

  for (const event of events) {
    if (event.time < since) continue;
    switch (event.type) {
      case "sale":
        add(event, "sale", event.buyer, event.collection, event.tokenId);
        add(event, "sell", event.seller, event.collection, event.tokenId);
        break;
      case "transfer":
        if (event.from === ZERO) add(event, "mint", event.to, event.collection, event.tokenId);
        // The transfer that settles a sale is not a transfer of its own.
        else if (!saleTxs.has(event.tx)) add(event, "transfer", event.from, event.collection, event.tokenId);
        break;
      case "tokenBuy":
      case "tokenSell": {
        const asset = config.ariwaToken ?? config.swapPool;
        if (asset) add(event, event.type === "tokenBuy" ? "token_buy" : "token_sell", event.wallet, asset, null, true);
        break;
      }
    }
  }
  return out;
}

/** An open offer or listing that has not earned its points yet. */
export interface HeldAward {
  /** Unix seconds at which it has been open long enough. */
  ready: number;
  award: PointsIngestEvent;
}
/** By order: `o<offer id>` or `l<listing id>`. */
export type HeldAwards = Record<string, HeldAward>;

/** Orders may end a few minutes early, so a "1 hour" one still counts. */
const EXPIRY_TOLERANCE_SECONDS = 300;
/** Wait for the blocks around `ready`, so a cancellation just before it is seen first. */
const RELEASE_DELAY_SECONDS = 30;

/** Dated when it was earned: the database drops events older than the pool's interval. */
const earned = ({ award }: HeldAward, time: number): PointsIngestEvent => ({ ...award, timestamp: time });

/**
 * Track new, closed and filled orders in chain order. Returns the awards that
 * filled orders earned. `floor` is the cheapest listing in a currency, if any.
 */
export function holdOrders(
  held: HeldAwards,
  events: readonly MarketEvent[],
  config: PointsConfig,
  since: number,
  floor: (collection: string, currency: string) => string | undefined,
): PointsIngestEvent[] {
  const out: PointsIngestEvent[] = [];
  const hold = (key: string, expiry: number, award: PointsIngestEvent) => {
    if (award.timestamp < since || expiry - award.timestamp < POINTS_HOLD_SECONDS - EXPIRY_TOLERANCE_SECONDS) return;
    held[key] = { ready: Math.min(award.timestamp + POINTS_HOLD_SECONDS, expiry), award };
  };
  const close = (key: string, time: number, filled: boolean) => {
    const order = held[key];
    if (!order) return;
    delete held[key];
    if (time >= order.ready) out.push(earned(order, order.ready));
    else if (filled) out.push(earned(order, time));
  };

  for (const event of events) {
    switch (event.type) {
      case "listed":
        hold(`l${event.id}`, event.expiry, pointEvent(event, "listing", event.seller, event.collection, event.tokenId, config));
        break;
      case "offerMade": {
        const lowest = floor(event.collection, event.currency);
        if (lowest !== undefined && BigInt(event.price) * 100n < BigInt(lowest) * BigInt(POINTS_MIN_OFFER_PERCENT)) break;
        const activity = event.tokenId === null ? "collection_offer" : "offer";
        hold(`o${event.id}`, event.expiry, pointEvent(event, activity, event.bidder, event.collection, event.tokenId, config));
        break;
      }
      case "listingCancelled":
        close(`l${event.id}`, event.time, false);
        break;
      case "offerCancelled":
        close(`o${event.id}`, event.time, false);
        break;
      case "sale":
        if (event.listingId !== "0") close(`l${event.listingId}`, event.time, true);
        if (event.offerId !== "0") close(`o${event.offerId}`, event.time, true);
        break;
    }
  }
  return out;
}

/**
 * Take out the orders that have been open long enough. Call only when every
 * block up to `now` was read. `dead` says a listing can no longer be bought
 * (its NFT moved away, or the approval was revoked).
 */
export function releaseOrders(
  held: HeldAwards,
  now: number,
  dead: (listingId: string, collection: string) => boolean,
): PointsIngestEvent[] {
  const out: PointsIngestEvent[] = [];
  for (const [key, order] of Object.entries(held)) {
    if (order.ready > now - RELEASE_DELAY_SECONDS) continue;
    delete held[key];
    if (key[0] === "l" && dead(key.slice(1), order.award.collection)) continue;
    out.push(earned(order, order.ready));
  }
  return out;
}
