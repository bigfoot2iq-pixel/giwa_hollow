/**
 * IPFS media mirror: shared by the browser (which URLs to try for a picture
 * or metadata file) and the Worker route that fills the mirror.
 *
 * Content on IPFS is addressed by its hash, so a file fetched once never
 * changes. The mirror stores each file in a public R2 bucket under
 * `ipfs/<cid>[/<path>]`; browsers read it from Cloudflare's edge without
 * running the Worker, and only a miss goes through `/media/ipfs/...`, which
 * races public gateways, stores the result and returns it.
 *
 * Pure (no `@/` imports) so the node test runner can load it directly.
 */

/** Same-origin Worker route that fills the mirror on a miss. */
export const MEDIA_FILL_BASE = "/media";

/**
 * Resized WebP copies live beside the originals, under `w800/ipfs/<cid>/...`.
 * One width serves everything from a 40px thumbnail to the mint page's artwork,
 * so each picture is resized once and is usually cached before its next use.
 */
export const RESIZED_WIDTH = 800;
export const RESIZED_PREFIX = `w${RESIZED_WIDTH}/`;

// CIDv0 (base58btc sha2-256) and CIDv1 in base32, which is what NFT tooling
// produces. Other multibase spellings are rare and simply skip the mirror.
const CID_V0 = /^Qm[1-9A-HJ-NP-Za-km-z]{44}$/;
const CID_V1 = /^b[a-z2-7]{50,120}$/;
// Conservative path segments: no percent-encoding (R2 would decode it into a
// different key), no dot segments, no empty segments.
const SEGMENT = /^[A-Za-z0-9_~-][A-Za-z0-9._~-]*$/;
const MAX_SEGMENTS = 8;
const MAX_PATH_LENGTH = 200;

export interface IpfsRef {
  cid: string;
  /** Path inside the CID, without leading slash ("" for the root object). */
  path: string;
  /** Object key in the mirror bucket, also its URL path under the media base. */
  key: string;
}

function isCid(value: string): boolean {
  return CID_V0.test(value) || CID_V1.test(value);
}

function build(cid: string, rawPath: string): IpfsRef | null {
  if (!isCid(cid)) return null;
  const trimmed = rawPath.replace(/^\/+/, "").replace(/\/+$/, "");
  if (trimmed.length > MAX_PATH_LENGTH) return null;
  const segments = trimmed ? trimmed.split("/") : [];
  if (segments.length > MAX_SEGMENTS) return null;
  if (!segments.every((s) => SEGMENT.test(s) && s !== "." && s !== "..")) return null;
  const path = segments.join("/");
  return { cid, path, key: path ? `ipfs/${cid}/${path}` : `ipfs/${cid}` };
}

function splitCidPath(value: string): IpfsRef | null {
  const slash = value.indexOf("/");
  return slash === -1 ? build(value, "") : build(value.slice(0, slash), value.slice(slash + 1));
}

/**
 * The IPFS object behind a media URL, or null when the URL is not plain IPFS
 * content. Understands `ipfs://`, path gateways (`https://host/ipfs/<cid>`),
 * subdomain gateways (`https://<cid>.ipfs.host/`) and bare CIDs. URLs with a
 * query string are left alone: gateways give some parameters meaning.
 */
export function parseIpfsRef(input: string): IpfsRef | null {
  if (typeof input !== "string") return null;
  const raw = input.trim().split("#")[0];
  if (!raw || raw.includes("?")) return null;

  if (raw.startsWith("ipfs://")) {
    return splitCidPath(raw.slice("ipfs://".length).replace(/^ipfs\//, ""));
  }
  if (raw.startsWith("Qm") || raw.startsWith("baf")) return splitCidPath(raw);

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;

  const subdomain = /^([a-z0-9]+)\.ipfs\./.exec(url.hostname);
  if (subdomain) return build(subdomain[1], url.pathname);

  const match = /^\/ipfs\/([^/]+)(\/.*)?$/.exec(url.pathname);
  return match ? build(match[1], match[2] ?? "") : null;
}

/** Validate a mirror key (`ipfs/<cid>[/<path>]`) as sent to the Worker route. */
export function parseIpfsKey(key: string): IpfsRef | null {
  if (typeof key !== "string" || !key.startsWith("ipfs/")) return null;
  const ref = splitCidPath(key.slice("ipfs/".length));
  // Reject anything that does not round-trip (e.g. trailing slashes).
  return ref && ref.key === key ? ref : null;
}

/**
 * URLs to try, in order, for one media source:
 * 1. the public mirror (`mediaBase`), served from Cloudflare's edge;
 * 2. the same-origin Worker route, which fills the mirror on a miss;
 * 3. the original URL (or `gateway` for a raw `ipfs://` URL).
 *
 * `resized` puts the resized copy, from the same two places, before those.
 *
 * Without a configured mirror, or for non-IPFS URLs, the source is returned
 * unchanged.
 */
export function mediaCandidates(
  url: string,
  mediaBase: string | undefined,
  gateway = "https://gateway.pinata.cloud/ipfs/",
  resized = false,
): string[] {
  const ref = mediaBase ? parseIpfsRef(url) : null;
  if (!ref || !mediaBase) return [url];
  const fallback = url.startsWith("ipfs://")
    ? `${gateway.replace(/\/?$/, "/")}${ref.key.slice("ipfs/".length)}`
    : url;
  const places = (key: string) => [`${mediaBase.replace(/\/+$/, "")}/${key}`, `${MEDIA_FILL_BASE}/${key}`];
  return [...new Set([...(resized ? places(RESIZED_PREFIX + ref.key) : []), ...places(ref.key), fallback])];
}

export type MediaType =
  | "image/png"
  | "image/jpeg"
  | "image/gif"
  | "image/webp"
  | "image/avif"
  | "application/json";

function startsWith(bytes: Uint8Array, offset: number, signature: string | number[]): boolean {
  const expected = typeof signature === "string" ? [...signature].map((c) => c.charCodeAt(0)) : signature;
  if (bytes.length < offset + expected.length) return false;
  return expected.every((byte, i) => bytes[offset + i] === byte);
}

/**
 * The file's real type from its bytes, or null when it is not something the
 * mirror will serve. Only raster images and valid JSON pass, so the media
 * origin can never be made to serve HTML, SVG or script.
 */
export function sniffMedia(bytes: Uint8Array): MediaType | null {
  if (startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, 0, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, 0, "GIF87a") || startsWith(bytes, 0, "GIF89a")) return "image/gif";
  if (startsWith(bytes, 0, "RIFF") && startsWith(bytes, 8, "WEBP")) return "image/webp";
  if (startsWith(bytes, 4, "ftyp") && (startsWith(bytes, 8, "avif") || startsWith(bytes, 8, "avis"))) {
    return "image/avif";
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const body = text.replace(/^﻿/, "").trim();
  if (!body.startsWith("{") && !body.startsWith("[")) return null;
  try {
    JSON.parse(body);
    return "application/json";
  } catch {
    return null;
  }
}
