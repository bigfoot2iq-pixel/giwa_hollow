import { zeroAddress, type Address } from "viem";
import { LAUNCHPAD_NFT_ADDRESS, contracts, giwaSepolia } from "@/lib/contracts/config";

/** Deployed AriwaMarketplace (scripts/deploy-marketplace.ts). */
export const MARKETPLACE_ADDRESS = (process.env.NEXT_PUBLIC_MARKETPLACE_ADDRESS || undefined) as
  | Address
  | undefined;

/** Block the marketplace was deployed at: the floor for every log scan. */
export const MARKETPLACE_DEPLOY_BLOCK = BigInt(
  process.env.NEXT_PUBLIC_MARKETPLACE_DEPLOY_BLOCK || "0",
);

export const IS_MARKETPLACE_CONFIGURED = Boolean(MARKETPLACE_ADDRESS);

/**
 * Where activity (sales, listings, offers, transfers) is read from.
 * `blockscout` uses the GIWA explorer's indexed log API, which answers any
 * range in one call. `rpc` walks `eth_getLogs` in 10k-block chunks and is meant
 * for a local Hardhat chain, which the explorer does not know about.
 */
export const MARKETPLACE_INDEXER: "blockscout" | "rpc" =
  process.env.NEXT_PUBLIC_MARKETPLACE_INDEXER === "rpc" ? "rpc" : "blockscout";

export const NATIVE_CURRENCY: Address = zeroAddress;
export const ARIWA_TOKEN_ADDRESS = contracts.ariwaToken.address as Address | undefined;

export const EXPLORER_URL = (
  process.env.NEXT_PUBLIC_EXPLORER_URL ||
  giwaSepolia.blockExplorers?.default.url ||
  "https://sepolia-explorer.giwa.io"
).replace(/\/$/, "");

/** Public IPFS gateway used for full-size artwork and token metadata. */
export const IPFS_GATEWAY = (
  process.env.NEXT_PUBLIC_IPFS_GATEWAY || "https://gateway.pinata.cloud/ipfs/"
).replace(/\/?$/, "/");

/**
 * Public base URL of the IPFS media mirror (the `ariwa-media` R2 bucket's
 * custom domain, e.g. https://media.ariwa.xyz). When set, IPFS pictures and
 * metadata load from Cloudflare's edge first, then from the Worker route that
 * fills the mirror, and only then from the public gateway. See lib/media.
 */
export const MEDIA_URL = (process.env.NEXT_PUBLIC_MEDIA_URL || "").replace(/\/+$/, "") || undefined;

/**
 * Banner artwork shipped with the app, keyed by collection slug. Wins over the
 * banner stored in the collection's on-chain metadata, so a collection can get
 * fresh art without an admin transaction.
 */
export const COLLECTION_BANNER_OVERRIDES: Record<string, string> = {
  ariwa: "/brand/ariwa-banner.jpg",
};

/**
 * Whether a collection is ARIWA's own, which the collection tables pin above
 * the rest. Matched by contract (the launchpad NFT) when that address is
 * configured, by the slug scripts/deploy-marketplace.ts registers it under
 * otherwise.
 */
export function isAriwaCollection(collection: { address: string; slug: string }): boolean {
  return LAUNCHPAD_NFT_ADDRESS
    ? collection.address.toLowerCase() === LAUNCHPAD_NFT_ADDRESS.toLowerCase()
    : collection.slug === "ariwa";
}

/** Route segments under /marketplace that can never be a collection slug. */
export const RESERVED_SLUGS = new Set(["request", "collections", "activity", "account", "admin", "new", "api"]);

export const BPS = 10_000;

/** Listing / offer durations offered in the UI. */
export const DURATIONS = [
  { label: "1 hour", seconds: 60 * 60 },
  { label: "1 day", seconds: 24 * 60 * 60 },
  { label: "3 days", seconds: 3 * 24 * 60 * 60 },
  { label: "7 days", seconds: 7 * 24 * 60 * 60 },
  { label: "1 month", seconds: 30 * 24 * 60 * 60 },
  { label: "3 months", seconds: 90 * 24 * 60 * 60 },
  { label: "6 months", seconds: 180 * 24 * 60 * 60 },
] as const;

export const DEFAULT_LISTING_DURATION = 30 * 24 * 60 * 60;
export const DEFAULT_OFFER_DURATION = 7 * 24 * 60 * 60;
