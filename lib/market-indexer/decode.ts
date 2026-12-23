/**
 * Hand-written decoding of the few event logs the indexer reads. A generic ABI
 * decoder costs many times more CPU, and the free plan may allow only 10 ms
 * per run. Pure, so the node test runner can load it.
 */

/** A log as `eth_getLogs` returns it. */
export interface RpcLog {
  address: string;
  topics: string[];
  data: string;
  blockNumber: string;
  blockTimestamp?: string;
  logIndex: string;
  transactionHash: string;
}

export const TOPIC = {
  listed: "0x9c99cb76dd0b49481f6c39b54d75b41fd2a1cb4dd59f8b83c8001d0a31125ac1",
  listingCancelled: "0xfc788b38c41970d2ccb639f5e6105c70a50cda1af832e3fbcf77bdda7e4f11c2",
  offerMade: "0x7ad1e2fb0c121c747ad0ab314e4e2bf2c84c784aaabf4c36795bdc82cd848c08",
  offerCancelled: "0x484147b537118d64d412586d4a207bc98691c1697b538111d504f4fb381fac6a",
  sale: "0xcfc6aca564849cac84a529ccec3ff31fdce9f4bd784f6a466201de3c657c0227",
  collectionAdded: "0x7092a83ca80ab83ec019941a86d19088c8dd2f746843b434b5e0d10e12710142",
  collectionUpdated: "0xdbf63a159642c27739f5978ff779a49fc68d48c567f5b1a75ad3d8a88b9a2772",
  currencyUpdated: "0x1a35102ad7ccac3b555eb9b62bf79737c60d8711cf2f9fdcf08c42c95db12dc7",
  transfer: "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
  approval: "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925",
  approvalForAll: "0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31",
  tokensPurchased: "0x0d1a0d5e3d583a0e92588799dd06e50fd78c07daf05f0cc06d7b848b1ca445f1",
  tokensSold: "0x6db63bebf1e6540277744df32846ebdb98385b1a73f2d5de49b28348add63f50",
} as const;

/** Token id the contract emits for collection-wide offers (uint256 max). */
const COLLECTION_OFFER_WORD = `0x${"f".repeat(64)}`;

interface Position {
  tx: string;
  block: number;
  logIndex: number;
  time: number;
}

export type MarketEvent = Position &
  (
    | { type: "listed"; collection: string; tokenId: string; id: string; seller: string; currency: string; price: string; expiry: number }
    | { type: "listingCancelled"; collection: string; tokenId: string; id: string; seller: string }
    | {
        type: "offerMade";
        collection: string;
        /** null: collection-wide. */
        tokenId: string | null;
        id: string;
        bidder: string;
        currency: string;
        price: string;
        quantity: number;
        expiry: number;
      }
    | { type: "offerCancelled"; collection: string; tokenId: string | null; id: string; bidder: string }
    | {
        type: "sale";
        collection: string;
        tokenId: string;
        buyer: string;
        seller: string;
        currency: string;
        price: string;
        listingId: string;
        offerId: string;
      }
    | { type: "collectionAdded"; collection: string; royaltyBps: number; royaltyReceiver: string; metadata: string }
    | { type: "collectionUpdated"; collection: string; enabled: boolean; royaltyBps: number; royaltyReceiver: string; metadata: string }
    | { type: "currencyUpdated"; currency: string; allowed: boolean }
    | { type: "transfer"; collection: string; from: string; to: string; tokenId: string }
    | { type: "approval"; collection: string; tokenId: string }
    | { type: "approvalForAll"; collection: string; owner: string; operator: string }
    | { type: "tokenBuy" | "tokenSell"; wallet: string }
  );

const topicAddress = (topic: string) => `0x${topic.slice(26).toLowerCase()}`;
const topicUint = (topic: string) => BigInt(topic).toString();
/** The nth 32-byte word of `data` (which starts with 0x), without a prefix. */
export const word = (data: string, n: number) => data.slice(2 + n * 64, 66 + n * 64);
export const wordAddress = (data: string, n: number) => `0x${word(data, n).slice(24).toLowerCase()}`;
export const wordUint = (data: string, n: number) => BigInt(`0x${word(data, n)}`).toString();
/** Small numbers only. A uint64 expiry past 2^53 loses precision, which no real date reaches. */
export const wordNumber = (data: string, n: number) => Number(`0x${word(data, n)}`);

function wordString(data: string, n: number): string {
  const at = wordNumber(data, n) / 32;
  const length = wordNumber(data, at);
  const start = 2 + (at + 1) * 64;
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = parseInt(data.slice(start + i * 2, start + i * 2 + 2), 16);
  return new TextDecoder().decode(bytes);
}

export interface Sources {
  marketplace: string;
  swapPool?: string;
}

/** Decode one log, or null when it is not an event the indexer uses. */
export function decodeLog(log: RpcLog, sources: Sources): MarketEvent | null {
  const { topics, data } = log;
  const address = log.address.toLowerCase();
  const at: Position = {
    tx: log.transactionHash,
    block: Number(log.blockNumber),
    logIndex: Number(log.logIndex),
    time: Number(log.blockTimestamp ?? 0),
  };

  if (address === sources.marketplace) {
    switch (topics[0]) {
      case TOPIC.listed:
        return {
          ...at,
          type: "listed",
          collection: topicAddress(topics[1]),
          tokenId: topicUint(topics[2]),
          id: topicUint(topics[3]),
          seller: wordAddress(data, 0),
          currency: wordAddress(data, 1),
          price: wordUint(data, 2),
          expiry: wordNumber(data, 3),
        };
      case TOPIC.listingCancelled:
        return {
          ...at,
          type: "listingCancelled",
          collection: topicAddress(topics[1]),
          tokenId: topicUint(topics[2]),
          id: topicUint(topics[3]),
          seller: wordAddress(data, 0),
        };
      case TOPIC.offerMade:
        return {
          ...at,
          type: "offerMade",
          collection: topicAddress(topics[1]),
          tokenId: topics[2] === COLLECTION_OFFER_WORD ? null : topicUint(topics[2]),
          id: topicUint(topics[3]),
          bidder: wordAddress(data, 0),
          currency: wordAddress(data, 1),
          price: wordUint(data, 2),
          quantity: wordNumber(data, 3),
          expiry: wordNumber(data, 4),
        };
      case TOPIC.offerCancelled:
        return {
          ...at,
          type: "offerCancelled",
          collection: topicAddress(topics[1]),
          tokenId: topics[2] === COLLECTION_OFFER_WORD ? null : topicUint(topics[2]),
          id: topicUint(topics[3]),
          bidder: wordAddress(data, 0),
        };
      case TOPIC.sale:
        return {
          ...at,
          type: "sale",
          collection: topicAddress(topics[1]),
          tokenId: topicUint(topics[2]),
          buyer: topicAddress(topics[3]),
          seller: wordAddress(data, 0),
          currency: wordAddress(data, 1),
          price: wordUint(data, 2),
          listingId: wordUint(data, 3),
          offerId: wordUint(data, 4),
        };
      case TOPIC.collectionAdded:
        return {
          ...at,
          type: "collectionAdded",
          collection: topicAddress(topics[1]),
          royaltyBps: wordNumber(data, 0),
          royaltyReceiver: wordAddress(data, 1),
          metadata: wordString(data, 2),
        };
      case TOPIC.collectionUpdated:
        return {
          ...at,
          type: "collectionUpdated",
          collection: topicAddress(topics[1]),
          enabled: wordNumber(data, 0) === 1,
          royaltyBps: wordNumber(data, 1),
          royaltyReceiver: wordAddress(data, 2),
          metadata: wordString(data, 3),
        };
      case TOPIC.currencyUpdated:
        return { ...at, type: "currencyUpdated", currency: topicAddress(topics[1]), allowed: wordNumber(data, 0) === 1 };
      default:
        return null;
    }
  }

  if (address === sources.swapPool) {
    if (topics[0] === TOPIC.tokensPurchased) return { ...at, type: "tokenBuy", wallet: topicAddress(topics[1]) };
    if (topics[0] === TOPIC.tokensSold) return { ...at, type: "tokenSell", wallet: topicAddress(topics[1]) };
    return null;
  }

  switch (topics[0]) {
    case TOPIC.transfer:
      // An ERC-20 Transfer has no tokenId topic.
      if (topics.length < 4) return null;
      return {
        ...at,
        type: "transfer",
        collection: address,
        from: topicAddress(topics[1]),
        to: topicAddress(topics[2]),
        tokenId: topicUint(topics[3]),
      };
    case TOPIC.approval:
      return topics.length < 4 ? null : { ...at, type: "approval", collection: address, tokenId: topicUint(topics[3]) };
    case TOPIC.approvalForAll:
      return { ...at, type: "approvalForAll", collection: address, owner: topicAddress(topics[1]), operator: topicAddress(topics[2]) };
    default:
      return null;
  }
}

/** Decode a batch in chain order. */
export function decodeLogs(logs: readonly RpcLog[], sources: Sources): MarketEvent[] {
  const out: MarketEvent[] = [];
  for (const log of logs) {
    const event = decodeLog(log, sources);
    if (event) out.push(event);
  }
  return out.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
}
