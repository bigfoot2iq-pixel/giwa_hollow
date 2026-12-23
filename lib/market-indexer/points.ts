/**
 * Maps chain events to the raw point events the database scores. Mirrors
 * syncMarketplacePoints (lib/marketplace/points-server.ts). Pure.
 */
import type { PointsIngestEvent } from "../marketplace/snapshot.ts";
import type { MarketEvent } from "./decode.ts";

const ZERO = `0x${"0".repeat(40)}`;

export interface PointsConfig {
  /** ARIWA's own collection. */
  launchpad?: string;
  ariwaToken?: string;
  swapPool?: string;
}

/** Expects whole blocks, so a sale and its settlement transfer arrive together. */
export function pointsEvents(events: readonly MarketEvent[], config: PointsConfig, since: number): PointsIngestEvent[] {
  const saleTxs = new Set<string>();
  for (const event of events) if (event.type === "sale") saleTxs.add(event.tx);

  const out: PointsIngestEvent[] = [];
  const add = (event: MarketEvent, activity: string, wallet: string, collection: string, tokenId: string | null, ariwa = false) => {
    if (wallet === ZERO) return;
    out.push({
      event_key: `${event.tx}:${event.logIndex}:${activity}`,
      scope: ariwa || collection === config.launchpad ? "ariwa" : "other",
      activity,
      wallet,
      collection,
      token_id: tokenId,
      tx_hash: event.tx,
      block_number: event.block,
      timestamp: event.time,
    });
  };

  for (const event of events) {
    if (event.time < since) continue;
    switch (event.type) {
      case "sale":
        add(event, "sale", event.buyer, event.collection, event.tokenId);
        add(event, "sell", event.seller, event.collection, event.tokenId);
        break;
      case "listed":
        add(event, "listing", event.seller, event.collection, event.tokenId);
        break;
      case "offerMade":
        add(event, event.tokenId === null ? "collection_offer" : "offer", event.bidder, event.collection, event.tokenId);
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
