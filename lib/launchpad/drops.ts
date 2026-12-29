/**
 * Launchpad collections as stored in D1: the shape, and validation of what the
 * admin submits. Pure (no `@/` imports) so tests can load it.
 */
import { isAddress } from "viem";
import { z } from "zod";
import { parseIpfsRef } from "../media/ipfs.ts";
import { normalizeSlug } from "../marketplace/metadata.ts";
import { normalizeHttpUrl } from "./url.ts";

export const DROPS_TABLE = "launchpad_collections";
export const ALLOWLIST_TABLE = "launchpad_allowlist";

/** What the admin picks. Sold out is not here: the contract's supply decides it. */
export const DROP_STATUSES = ["upcoming", "open"] as const;
export type DropListing = (typeof DROP_STATUSES)[number];

/** The tabs on /launchpad. */
export type DropTab = DropListing | "soldout";

export const dropTab = (status: DropListing, supply?: { totalMinted: bigint; maxSupply: bigint }): DropTab =>
  supply && supply.totalMinted >= supply.maxSupply ? "soldout" : status;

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
  website_url: string | null;
  x_url: string | null;
  discord_url: string | null;
  telegram_url: string | null;
  published: boolean;
  status: DropListing;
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

/** The contract's base URI for a metadata folder, with the trailing slash it needs. */
export function metadataBaseUri(folder: string): string | null {
  const ref = parseIpfsRef(folder);
  return ref ? `ipfs://${ref.key.slice("ipfs/".length)}/` : null;
}

/** Optional link: blank clears it, anything else has to be a usable URL. */
const optionalUrl = (label: string, normalize: (value: string) => string | null) =>
  z
    .string()
    .max(500)
    .nullable()
    .transform((value, ctx) => {
      if (!value?.trim()) return null;
      const url = normalize(value);
      if (!url) ctx.addIssue({ code: "custom", message: `${label} is not a valid link.` });
      return url;
    });

const required = (label: string, max: number) =>
  z.string().trim().min(1, `${label} is required.`).max(max, `${label} can be up to ${max} characters.`);

const fields = z.object({
  slug: z.string().transform((value, ctx) => {
    const slug = normalizeSlug(value);
    if (!slug) ctx.addIssue({ code: "custom", message: "The page link can only use letters, numbers and dashes." });
    else if (RESERVED_DROP_SLUGS.has(slug)) ctx.addIssue({ code: "custom", message: `/launchpad/${slug} is already in use.` });
    return slug ?? "";
  }),
  name: required("Name", 80),
  symbol: required("Symbol", 16),
  description: required("Description", 2000),
  image_url: required("Cover art", 500).transform((value, ctx) => {
    const url = normalizeArt(value);
    if (!url) ctx.addIssue({ code: "custom", message: "Cover art needs an IPFS link or an https URL." });
    return url ?? "";
  }),
  banner_url: optionalUrl("Banner", normalizeArt),
  website_url: optionalUrl("Website", normalizeHttpUrl),
  x_url: optionalUrl("X", normalizeHttpUrl),
  discord_url: optionalUrl("Discord", normalizeHttpUrl),
  telegram_url: optionalUrl("Telegram", normalizeHttpUrl),
});

export const createDropSchema = fields;

export const updateDropSchema = fields
  .extend({
    contract_address: z
      .string()
      .refine((value) => isAddress(value, { strict: false }), "That is not a contract address.")
      .transform((value) => value.toLowerCase()),
    published: z.boolean(),
    status: z.enum(DROP_STATUSES),
  })
  .partial()
  .refine((value) => Object.values(value).some((entry) => entry !== undefined), "Nothing to update.");

const hex32 = /^0x[0-9a-f]{64}$/;

export const allowlistUploadSchema = z.object({
  root: z.string().regex(hex32),
  entries: z
    .array(z.object({ wallet: z.string().regex(/^0x[0-9a-f]{40}$/), proof: z.string().regex(/^(?:[0-9a-f]{64}){0,32}$/) }))
    .min(1)
    .max(1000),
});

export const isRoot = (value: string | null): value is `0x${string}` => value !== null && hex32.test(value);
