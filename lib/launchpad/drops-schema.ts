/** Validation of what the admin submits for a launchpad collection. */
import { isAddress } from "viem";
import { z } from "zod";
import { normalizeSlug } from "../marketplace/metadata.ts";
import { MAX_SUBMITTED_WALLETS } from "./submissions.ts";
import { DROP_STATUSES, RESERVED_DROP_SLUGS, isRoot, metadataBaseUri, normalizeArt } from "./drops.ts";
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

/** What a creator has to fill in. */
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
  gallery_1_url: optionalUrl("Artwork 1", normalizeArt),
  gallery_2_url: optionalUrl("Artwork 2", normalizeArt),
  gallery_3_url: optionalUrl("Artwork 3", normalizeArt),
  gallery_4_url: optionalUrl("Artwork 4", normalizeArt),
  website_url: optionalUrl("Website", normalizeHttpUrl),
  x_url: optionalUrl("X", normalizeHttpUrl),
  discord_url: optionalUrl("Discord", normalizeHttpUrl),
  telegram_url: optionalUrl("Telegram", normalizeHttpUrl),
});

/** The admin can leave these empty and add them later. */
const adminFields = fields.extend({
  symbol: optionalText("Symbol", 16),
  description: optionalText("Description", 2000),
  image_url: optionalUrl("Cover art", normalizeArt).transform((value) => value ?? ""),
});

export const createDropSchema = adminFields;

/** With the submission it comes from, when a creator filled it in. */
export const newCollectionSchema = adminFields.extend({ submission_id: z.string().max(64).optional() });

export const updateDropSchema = adminFields
  .extend({
    contract_address: z
      .string()
      .refine((value) => isAddress(value, { strict: false }), "That is not a contract address.")
      .transform((value) => value.toLowerCase()),
    published: z.boolean(),
    status: z.enum(DROP_STATUSES),
    auto_open: z.boolean(),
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

const unixTime = z.number().int().positive().max(253_402_300_799).nullable();
const submittedPhase = z.object({
  enabled: z.boolean(),
  endsAt: unixTime,
  price: z.string().max(80),
  limit: z.string().max(10),
  // An address and its line break take 43 characters.
  wallets: z.string().max(MAX_SUBMITTED_WALLETS * 43),
});

/**
 * What a creator submits. The browser explains schedule mistakes, and the
 * admin's deployment and the contract check them again.
 */
export const submissionFormSchema = z.object({
  details: fields,
  supply: z.string().trim().regex(/^[1-9]\d{0,8}$/, "Enter how many NFTs the collection has."),
  payment: z.string().refine((value) => isAddress(value, { strict: false }), "Pick a payment currency."),
  art: z.object({
    folder: z.string().max(500).refine((value) => metadataBaseUri(value) !== null, "Enter the IPFS folder that holds the metadata files."),
    suffix: z.enum([".json", ""]),
  }),
  schedule: z.object({
    startsAt: unixTime,
    phases: z
      .object({ 0: submittedPhase, 1: submittedPhase, 2: submittedPhase })
      .refine(
        (phases) => phases[0].wallets.length + phases[1].wallets.length <= MAX_SUBMITTED_WALLETS * 43,
        `The wallet lists can hold up to ${MAX_SUBMITTED_WALLETS.toLocaleString("en-US")} wallets together.`,
      ),
  }),
});

export const grantAccessSchema = z.object({
  wallet: z
    .string()
    .trim()
    .refine((value) => isAddress(value, { strict: false }), "That is not a wallet address.")
    .transform((value) => value.toLowerCase()),
  request_id: z.string().max(64).optional(),
});

export const sendBackSchema = z.object({
  admin_note: z.string().trim().min(1, "Write what the creator has to change.").max(2000),
});
