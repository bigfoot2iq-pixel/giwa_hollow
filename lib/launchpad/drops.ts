/**
 * Launchpad collections as stored in D1. The public pages load this, so what
 * validates the admin's input (and needs zod) is in drops-schema.ts.
 * Pure (no `@/` imports) so tests can load it.
 */
import { parseIpfsRef } from "../media/ipfs.ts";
import type { DropState } from "./schedule.ts";
import { normalizeHttpUrl } from "./url.ts";

export const DROPS_TABLE = "launchpad_collections";
export const ALLOWLIST_TABLE = "launchpad_allowlist";

/** What the admin picks. Sold out is not here: the contract's supply decides it. */
export const DROP_STATUSES = ["upcoming", "open"] as const;
export type DropListing = (typeof DROP_STATUSES)[number];

/**
 * The status visitors see. With `auto_open` the contract's own schedule opens
 * the collection, so it goes live on time without anyone switching it.
 */
export const dropListing = (drop: Pick<LaunchpadDrop, "status" | "auto_open">, state: DropState | undefined): DropListing =>
  drop.auto_open && (state?.status === "live" || state?.status === "ended") ? "open" : drop.status;

/** The tabs on /launchpad. */
export type DropTab = DropListing | "soldout" | "ended";

/** A collection still held as Upcoming stays there, even when its schedule has passed. */
export const dropTab = (listing: DropListing, state?: DropState["status"]): DropTab => {
  if (state === "soldout") return "soldout";
  return listing === "open" && state === "ended" ? "ended" : listing;
};

/** The tab /launchpad starts on: Open when anything is open, otherwise Upcoming. */
export const defaultDropTab = (tabs: DropTab[]): DropTab => (tabs.includes("open") ? "open" : "upcoming");

export interface LaunchpadDrop {
  id: string;
  slug: string;
  name: string;
  symbol: string;
  description: string;
  /** Null while the contract is not deployed. */
  contract_address: `0x${string}` | null;
  image_url: string;
  banner_url: string | null;
  /** Shown in the artwork frame on the mint tab, in place of the cover. */
  gallery_1_url: string | null;
  gallery_2_url: string | null;
  gallery_3_url: string | null;
  gallery_4_url: string | null;
  website_url: string | null;
  x_url: string | null;
  discord_url: string | null;
  telegram_url: string | null;
  published: boolean;
  status: DropListing;
  /** Opens by itself when its schedule starts. */
  auto_open: boolean;
  created_at: string;
  updated_at: string;
}

/** Paths under /launchpad that are pages of their own. */
export const RESERVED_DROP_SLUGS = new Set(["ariwa", "request"]);

/** `ipfs://<cid>[/<path>]` for any spelling of an IPFS link, or an https URL. */
export function normalizeArt(value: string): string | null {
  const ref = parseIpfsRef(value);
  if (ref) return `ipfs://${ref.key.slice("ipfs/".length)}`;
  return value.trim().startsWith("ipfs:") ? null : normalizeHttpUrl(value);
}

/** For one uploaded artwork picture. */
export const MAX_ARTWORK_BYTES = 8 * 1024 * 1024;
export const GALLERY_KEYS = ["gallery_1_url", "gallery_2_url", "gallery_3_url", "gallery_4_url"] as const;

/** The pictures for the artwork frame: the admin's own, or the cover when there are none. */
export function dropPictures(drop: Pick<LaunchpadDrop, "image_url" | (typeof GALLERY_KEYS)[number]>): string[] {
  const gallery = GALLERY_KEYS.flatMap((key) => drop[key] || []);
  return gallery.length ? gallery : [drop.image_url];
}

/** The contract's base URI for a metadata folder, with the trailing slash it needs. */
export function metadataBaseUri(folder: string): string | null {
  const ref = parseIpfsRef(folder);
  return ref ? `ipfs://${ref.key.slice("ipfs/".length)}/` : null;
}

export const isRoot = (value: string | null): value is `0x${string}` => value !== null && /^0x[0-9a-f]{64}$/.test(value);
