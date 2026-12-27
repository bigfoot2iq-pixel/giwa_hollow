import type { Address, Hex } from "viem";

/** Badge the admin grants a collection. Gold is the higher of the two tiers. */
export type VerificationTier = "none" | "standard" | "gold";

/** Website metadata stored on-chain with each launched collection. */
export interface CollectionMetadata {
  name: string;
  slug: string;
  description?: string;
  /** Square avatar. Root-relative, https, ipfs:// or ar://. */
  image?: string;
  /** Wide banner. Falls back to a mosaic of the collection's art. */
  banner?: string;
  website?: string;
  x?: string;
  discord?: string;
  telegram?: string;
  /** Static trait manifest built by scripts/build-marketplace-assets.mjs. */
  manifest?: string;
  /** Thumbnail URL template with `{id}`, e.g. /marketplace/ariwa/thumbs/{id}.webp. */
  thumbnail?: string;
  /** First token id when the collection mints sequentially. */
  startTokenId?: number;
  /** Known total supply, used when the contract has no totalSupply(). */
  supply?: number;
  featured?: boolean;
  /** Admin-granted badge shown next to the collection's name. */
  verified?: boolean;
  /** Upgrades `verified` to the gold badge. Meaningless without `verified`. */
  verifiedTier?: "gold";
}

export interface MarketCollection {
  address: Address;
  enabled: boolean;
  royaltyBps: number;
  royaltyReceiver: Address;
  addedAt: number;
  meta: CollectionMetadata;
  /** Lower-case slug used in URLs. */
  slug: string;
}

export interface MarketListing {
  id: bigint;
  seller: Address;
  expiry: number;
  active: boolean;
  collection: Address;
  createdAt: number;
  currency: Address;
  tokenId: bigint;
  price: bigint;
  /** Buyable right now (active, unexpired, seller still owns + approved). */
  valid: boolean;
}

export interface MarketOffer {
  id: bigint;
  bidder: Address;
  expiry: number;
  active: boolean;
  isCollectionOffer: boolean;
  collection: Address;
  quantity: number;
  createdAt: number;
  currency: Address;
  tokenId: bigint;
  /** Price per item. */
  price: bigint;
  valid: boolean;
}

export interface TokenTrait {
  type: string;
  value: string;
  /** Tokens sharing this value; undefined when the collection has no manifest. */
  count?: number;
  /** Share of the collection, 0..1. */
  share?: number;
}

export interface TokenMeta {
  collection: Address;
  tokenId: bigint;
  name: string;
  description?: string;
  /** Small image for grids. */
  thumbnail?: string;
  /** Full-size image. */
  image?: string;
  animationUrl?: string;
  traits: TokenTrait[];
  /** 1 = rarest. Only for collections with a manifest. */
  rank?: number;
  externalUrl?: string;
  tokenUri?: string;
}

export type ActivityKind =
  | "sale"
  | "listing"
  | "listing_cancelled"
  | "offer"
  | "collection_offer"
  | "offer_cancelled"
  | "transfer"
  | "mint";

export interface ActivityItem {
  key: string;
  kind: ActivityKind;
  collection: Address;
  /** null for collection-wide offers. */
  tokenId: bigint | null;
  price?: bigint;
  currency?: Address;
  quantity?: number;
  from?: Address;
  to?: Address;
  listingId?: bigint;
  offerId?: bigint;
  txHash: Hex;
  blockNumber: bigint;
  logIndex: number;
  timestamp: number;
}

export interface CurrencyInfo {
  address: Address;
  symbol: string;
  decimals: number;
  name: string;
  native: boolean;
}
