/**
 * Parsing for the two kinds of metadata the marketplace renders:
 *
 * - collection metadata: a JSON blob the admin stores on-chain with each
 *   launched collection (name, slug, avatar, banner, links, asset hints);
 * - token metadata: the standard ERC-721 JSON behind `tokenURI`.
 *
 * Both come from outside the app (an admin form, or any NFT contract), so
 * every field is type-checked and every URL is restricted to safe schemes
 * before it can reach an `href` or `src`.
 *
 * Pure (no `@/` imports) so the node test runner can load it directly.
 */
import type { CollectionMetadata, TokenTrait, VerificationTier } from "./types.ts";

const DEFAULT_IPFS_GATEWAY = "https://gateway.pinata.cloud/ipfs/";

function gateway(): string {
  const configured =
    typeof process !== "undefined" ? process.env?.NEXT_PUBLIC_IPFS_GATEWAY : undefined;
  return (configured || DEFAULT_IPFS_GATEWAY).replace(/\/?$/, "/");
}

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export function normalizeSlug(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const slug = value.trim().toLowerCase();
  return SLUG_PATTERN.test(slug) ? slug : null;
}

/** Turn a display name into a URL slug ("Hollow Residents!" -> "hollow-residents"). */
export function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
}

function str(value: unknown, max = 2000): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

function positiveInt(value: unknown): number | undefined {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

/** Links shown as buttons: http(s) only. */
export function safeLink(value: unknown): string | undefined {
  const raw = str(value, 500);
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Media sources: root-relative app paths, http(s), ipfs:// and ar:// (resolved
 * through public gateways) and inline `data:image/*`. Everything else
 * (javascript:, protocol-relative, data:text/html, ...) is dropped.
 */
export function resolveMediaUrl(value: unknown): string | undefined {
  const raw = str(value, 100_000);
  if (!raw) return undefined;

  if (raw.startsWith("/") && !raw.startsWith("//")) return raw;
  if (raw.startsWith("ipfs://")) {
    const path = raw.slice("ipfs://".length).replace(/^ipfs\//, "");
    return path ? gateway() + path : undefined;
  }
  if (raw.startsWith("ar://")) {
    const path = raw.slice("ar://".length);
    return path ? `https://arweave.net/${path}` : undefined;
  }
  if (/^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml)[;,]/i.test(raw)) return raw;
  if (/^[a-z0-9]{46,}(\/.*)?$/i.test(raw) && (raw.startsWith("Qm") || raw.startsWith("baf"))) {
    return gateway() + raw;
  }
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    // Rewrite other public gateways' /ipfs/ paths to the configured one only
    // when they are plain http (mixed content); keep https gateways as-is.
    if (url.protocol === "http:" && url.pathname.startsWith("/ipfs/")) {
      return gateway() + url.pathname.slice("/ipfs/".length) + url.search;
    }
    return url.toString();
  } catch {
    return undefined;
  }
}

/** Parse the on-chain collection metadata blob. Never throws. */
export function parseCollectionMetadata(raw: string, address: string): CollectionMetadata {
  let json: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      json = parsed as Record<string, unknown>;
    }
  } catch {
    json = {};
  }

  const name = str(json.name, 120) ?? `Collection ${address.slice(0, 6)}…${address.slice(-4)}`;
  const slug = normalizeSlug(json.slug) ?? address.toLowerCase();
  const thumbnail = str(json.thumbnail, 300);
  const manifest = str(json.manifest, 300);

  return {
    name,
    slug,
    description: str(json.description, 4000),
    image: resolveMediaUrl(json.image),
    banner: resolveMediaUrl(json.banner),
    website: safeLink(json.website),
    x: safeLink(json.x),
    discord: safeLink(json.discord),
    telegram: safeLink(json.telegram),
    manifest:
      manifest && manifest.startsWith("/") && !manifest.startsWith("//") ? manifest : safeLink(manifest),
    thumbnail: thumbnail && thumbnail.includes("{id}") && resolveMediaUrl(thumbnail.replace("{id}", "1"))
      ? thumbnail
      : undefined,
    startTokenId: positiveInt(json.startTokenId),
    supply: positiveInt(json.supply),
    featured: json.featured === true,
    ...verificationFields(
      json.verified !== true ? "none" : json.verifiedTier === "gold" ? "gold" : "standard",
    ),
  };
}

/** The badge a collection carries. */
export function verificationTier(
  meta: Pick<CollectionMetadata, "verified" | "verifiedTier">,
): VerificationTier {
  if (!meta.verified) return "none";
  return meta.verifiedTier === "gold" ? "gold" : "standard";
}

/** Metadata fields for a badge; spread over existing metadata to replace it. */
export function verificationFields(
  tier: VerificationTier,
): Pick<CollectionMetadata, "verified" | "verifiedTier"> {
  return { verified: tier !== "none", verifiedTier: tier === "gold" ? "gold" : undefined };
}

/** Serialize collection metadata for an admin write, dropping empty fields. */
export function serializeCollectionMetadata(meta: CollectionMetadata): string {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (value === undefined || value === null || value === "") continue;
    if ((key === "featured" || key === "verified") && value !== true) continue;
    out[key] = value;
  }
  return JSON.stringify(out);
}

/** `{id}` template -> concrete URL. */
export function fillTemplate(template: string, tokenId: bigint | number | string): string {
  return template.replaceAll("{id}", String(tokenId));
}

export interface ParsedTokenJson {
  name?: string;
  description?: string;
  image?: string;
  animationUrl?: string;
  externalUrl?: string;
  traits: TokenTrait[];
}

/** Decode a `data:application/json` token URI, base64 or percent-encoded. */
export function decodeDataJson(uri: string): unknown {
  const match = /^data:application\/json(;[^,]*)?,(.*)$/is.exec(uri);
  if (!match) return null;
  const isBase64 = /;base64/i.test(match[1] ?? "");
  const body = match[2];
  const text = isBase64
    ? typeof atob === "function"
      ? new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)))
      : Buffer.from(body, "base64").toString("utf8")
    : decodeURIComponent(body);
  return JSON.parse(text);
}

/** Normalize an ERC-721 metadata JSON object. */
export function parseTokenJson(json: unknown): ParsedTokenJson {
  if (!json || typeof json !== "object" || Array.isArray(json)) return { traits: [] };
  const record = json as Record<string, unknown>;
  const attributes = Array.isArray(record.attributes) ? record.attributes : [];
  const traits: TokenTrait[] = [];
  for (const attribute of attributes.slice(0, 64)) {
    if (!attribute || typeof attribute !== "object") continue;
    const a = attribute as Record<string, unknown>;
    const type = str(a.trait_type, 80) ?? "Trait";
    const rawValue = a.value;
    const value =
      typeof rawValue === "string"
        ? rawValue.trim().slice(0, 120)
        : typeof rawValue === "number" || typeof rawValue === "boolean"
          ? String(rawValue)
          : "";
    if (value) traits.push({ type, value });
  }

  return {
    name: str(record.name, 200),
    description: str(record.description, 4000),
    image: resolveMediaUrl(record.image ?? record.image_url),
    animationUrl: resolveMediaUrl(record.animation_url),
    externalUrl: safeLink(record.external_url),
    traits,
  };
}
