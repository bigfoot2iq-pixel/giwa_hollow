/**
 * Shared validation for marketplace listing requests (public form + API).
 * Pure apart from zod/viem so the node test runner can load it.
 */
import { isAddress } from "viem";
import { z } from "zod";

export const MARKETPLACE_REQUESTS_TABLE = "marketplace_collection_requests";
export const MARKETPLACE_REQUESTS_MIGRATION = "supabase/migrations/20261120_marketplace_requests.sql";

export const REQUEST_STATUSES = ["pending", "reviewing", "approved", "rejected", "launched"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

const RESERVED = new Set(["request", "account", "admin", "new", "api"]);

function normalizeUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!url.hostname.includes(".")) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Links: http(s) only, scheme added when missing. */
const optionalUrl = z
  .union([z.string().max(500), z.null(), z.undefined()])
  .transform((value, ctx) => {
    const trimmed = (value ?? "").trim();
    if (!trimmed) return null;
    const normalized = normalizeUrl(trimmed);
    if (!normalized) {
      ctx.addIssue({ code: "custom", message: "Enter a valid link, e.g. https://example.com" });
      return null;
    }
    return normalized;
  });

/** Images may also be ipfs:// or ar:// URIs. */
const optionalMedia = z
  .union([z.string().max(500), z.null(), z.undefined()])
  .transform((value, ctx) => {
    const trimmed = (value ?? "").trim();
    if (!trimmed) return null;
    if (/^(ipfs|ar):\/\/[A-Za-z0-9._\-/]+$/.test(trimmed)) return trimmed;
    const normalized = normalizeUrl(trimmed);
    if (!normalized) {
      ctx.addIssue({ code: "custom", message: "Enter an https://, ipfs:// or ar:// image link" });
      return null;
    }
    return normalized;
  });

const optionalAddress = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((value) => (value ?? "").trim() || null)
  .refine((value) => value === null || isAddress(value), "Enter a valid 0x address");

export const requestSchema = z
  .object({
    contract_address: z
      .string()
      .trim()
      .refine((value) => isAddress(value), "Enter the collection's 0x contract address"),
    collection_name: z.string().trim().min(2, "Name is too short").max(120),
    slug: z
      .union([z.string(), z.null(), z.undefined()])
      .transform((value) => (value ?? "").trim().toLowerCase() || null)
      .refine(
        (value) => value === null || (/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(value) && !RESERVED.has(value)),
        "Use lowercase letters, numbers and dashes",
      ),
    description: z.string().trim().min(20, "Tell collectors a little more (20+ characters)").max(2000),
    logo_url: optionalMedia,
    banner_url: optionalMedia,
    website_url: optionalUrl,
    x_url: optionalUrl,
    discord_url: optionalUrl,
    telegram_url: optionalUrl,
    royalty_bps: z.number().int().min(0).max(1000, "Creator earnings can be at most 10%"),
    royalty_receiver: optionalAddress,
    creator_wallet: optionalAddress,
    contact_email: z
      .union([z.string().max(320), z.null(), z.undefined()])
      .transform((value) => (value ?? "").trim() || null)
      .refine((value) => value === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), "Enter a valid email"),
    contact_x: z
      .union([z.string().max(100), z.null(), z.undefined()])
      .transform((value) => (value ?? "").trim().replace(/^@/, "") || null)
      .refine((value) => value === null || /^[A-Za-z0-9_]{1,15}$/.test(value), "Enter a valid X handle"),
    notes: z
      .union([z.string().max(2000), z.null(), z.undefined()])
      .transform((value) => (value ?? "").trim() || null),
    // Honeypot: real users never fill this hidden field.
    company_website: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.contact_email && !data.contact_x) {
      ctx.addIssue({ code: "custom", path: ["contact_email"], message: "Add an email or an X handle so we can reach you" });
    }
    if (data.royalty_bps > 0 && !data.royalty_receiver) {
      ctx.addIssue({ code: "custom", path: ["royalty_receiver"], message: "Add the wallet that receives creator earnings" });
    }
  });

export type MarketplaceRequestInput = z.input<typeof requestSchema>;
export type MarketplaceRequestData = z.output<typeof requestSchema>;

export const adminUpdateSchema = z.object({
  status: z.enum(REQUEST_STATUSES).optional(),
  admin_notes: z.string().trim().max(4000).nullable().optional(),
  launch_tx: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/, "Invalid transaction hash")
    .nullable()
    .optional(),
});

export interface MarketplaceRequestRow {
  id: string;
  contract_address: string;
  collection_name: string;
  slug: string | null;
  description: string;
  logo_url: string | null;
  banner_url: string | null;
  website_url: string | null;
  x_url: string | null;
  discord_url: string | null;
  telegram_url: string | null;
  royalty_bps: number;
  royalty_receiver: string | null;
  creator_wallet: string | null;
  contact_email: string | null;
  contact_x: string | null;
  notes: string | null;
  onchain_name: string | null;
  onchain_symbol: string | null;
  onchain_supply: string | null;
  status: RequestStatus;
  admin_notes: string | null;
  launch_tx: string | null;
  created_at: string;
  updated_at: string;
}
