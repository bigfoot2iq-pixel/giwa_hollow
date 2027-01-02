/** Validation of what the admin submits for a launchpad collection. */
import { isAddress } from "viem";
import { z } from "zod";
import { normalizeSlug } from "../marketplace/metadata.ts";
import { DROP_STATUSES, RESERVED_DROP_SLUGS, isRoot, normalizeArt } from "./drops.ts";
import { normalizeHttpUrl } from "./url.ts";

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

const optionalText = (label: string, max: number) =>
  z
    .string()
    .trim()
    .max(max, `${label} can be up to ${max} characters.`)
    .nullable()
    .transform((value) => value ?? "");

const fields = z.object({
  slug: z.string().transform((value, ctx) => {
    const slug = normalizeSlug(value);
    if (!slug) ctx.addIssue({ code: "custom", message: "The page link can only use letters, numbers and dashes." });
    else if (RESERVED_DROP_SLUGS.has(slug)) ctx.addIssue({ code: "custom", message: `/launchpad/${slug} is already in use.` });
    return slug ?? "";
  }),
  name: required("Name", 80),
  symbol: optionalText("Symbol", 16),
  description: optionalText("Description", 2000),
  image_url: z
    .string()
    .max(500)
    .nullable()
    .transform((value, ctx) => {
      if (!value?.trim()) return "";
      const url = normalizeArt(value);
      if (!url) ctx.addIssue({ code: "custom", message: "Cover art needs an IPFS link or an https URL." });
      return url ?? "";
    }),
  banner_url: optionalUrl("Banner", normalizeArt),
  gallery_1_url: optionalUrl("Artwork 1", normalizeArt),
  gallery_2_url: optionalUrl("Artwork 2", normalizeArt),
  gallery_3_url: optionalUrl("Artwork 3", normalizeArt),
  gallery_4_url: optionalUrl("Artwork 4", normalizeArt),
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

export const allowlistUploadSchema = z.object({
  root: z.string().refine(isRoot),
  entries: z
    .array(z.object({ wallet: z.string().regex(/^0x[0-9a-f]{40}$/), proof: z.string().regex(/^(?:[0-9a-f]{64}){0,32}$/) }))
    .min(1)
    .max(1000),
});
