/**
 * `/media/ipfs/<cid>[/<path>]`: fills the IPFS media mirror.
 *
 * Browsers first try the public mirror bucket directly (no Worker involved).
 * Only on a miss do they come here: this route checks the bucket again, races
 * public IPFS gateways (a hedged second wave starts if the first is slow),
 * stores the winner in R2 and returns it. Each file is fetched from IPFS once;
 * after that every visitor gets it from Cloudflare's edge.
 *
 * Served by the custom Worker entry (worker.ts) before the Next.js server is
 * loaded, so a fill costs a few ms of CPU. Pure apart from the injected fetch
 * and bucket, so the node test runner can exercise it.
 */
import { parseIpfsKey, sniffMedia, type IpfsRef, type MediaType } from "./ipfs.ts";

/** Minimal structural view of the R2 binding used here. */
export interface MediaObject {
  body: ReadableStream;
  size: number;
  httpMetadata?: { contentType?: string };
}

export interface MediaBucket {
  get(key: string): Promise<MediaObject | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView,
    options?: { httpMetadata?: { contentType?: string; cacheControl?: string } },
  ): Promise<unknown>;
}

export interface MediaEnv {
  MEDIA_BUCKET?: MediaBucket;
}

export interface MediaContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface GatewaySpec {
  /** Path-gateway base ending in `/ipfs/`. */
  base: string;
  /** Start this attempt only if nothing has answered after this long. */
  delayMs: number;
}

/**
 * Filebase answered in ~0.5 s where Pinata's public gateway took 3.5–7 s
 * (measured November 2026). ipfs.io and dweb.link rate-limit aggressively, so
 * they only join as a hedge when the first wave is slow.
 */
export const DEFAULT_GATEWAYS: readonly GatewaySpec[] = [
  { base: "https://ipfs.filebase.io/ipfs/", delayMs: 0 },
  { base: "https://gateway.pinata.cloud/ipfs/", delayMs: 0 },
  { base: "https://ipfs.io/ipfs/", delayMs: 2_500 },
  { base: "https://dweb.link/ipfs/", delayMs: 2_500 },
];

export const MEDIA_ROUTE_PREFIX = "/media/ipfs/";
const IMMUTABLE = "public, max-age=31536000, immutable";
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_JSON_BYTES = 512 * 1024;
const FILL_TIMEOUT_MS = 25_000;

export interface MediaOptions {
  fetch?: typeof fetch;
  gateways?: readonly GatewaySpec[];
  maxImageBytes?: number;
  maxJsonBytes?: number;
  timeoutMs?: number;
}

class FillError extends Error {
  readonly status: 413 | 415 | 502;
  constructor(status: 413 | 415 | 502, message: string) {
    super(message);
    this.status = status;
  }
}

function mediaHeaders(contentType: string, source: "hit" | "fill"): Headers {
  return new Headers({
    "content-type": contentType,
    "cache-control": IMMUTABLE,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "access-control-allow-origin": "*",
    "x-ariwa-media": source,
  });
}

function errorResponse(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "access-control-allow-origin": "*",
    },
  });
}

async function readCapped(response: Response, max: number): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) throw new FillError(413, "File too large");
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new FillError(413, "File too large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

interface Filled {
  bytes: Uint8Array<ArrayBuffer>;
  contentType: MediaType;
}

async function attempt(
  ref: IpfsRef,
  gateway: GatewaySpec,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
  maxImageBytes: number,
  maxJsonBytes: number,
): Promise<Filled> {
  await wait(gateway.delayMs, signal);
  const target = `${gateway.base}${ref.key.slice("ipfs/".length)}`;
  const response = await fetchImpl(target, {
    signal,
    redirect: "follow",
    headers: { accept: "image/avif,image/webp,image/*,application/json;q=0.9,*/*;q=0.5" },
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new FillError(502, `Gateway ${response.status}`);
  }
  const bytes = await readCapped(response, Math.max(maxImageBytes, maxJsonBytes));
  const contentType = sniffMedia(bytes);
  if (!contentType) throw new FillError(415, "Unsupported media type");
  const limit = contentType === "application/json" ? maxJsonBytes : maxImageBytes;
  if (bytes.byteLength > limit) throw new FillError(413, "File too large");
  return { bytes, contentType };
}

async function fill(ref: IpfsRef, options: Required<Omit<MediaOptions, "fetch">> & { fetch: typeof fetch }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    return await Promise.any(
      options.gateways.map((gateway) =>
        attempt(ref, gateway, controller.signal, options.fetch, options.maxImageBytes, options.maxJsonBytes),
      ),
    );
  } catch (error) {
    // Report the most specific reason any gateway gave.
    const reasons = error instanceof AggregateError ? error.errors : [error];
    const statuses = reasons.map((r) => (r instanceof FillError ? r.status : 502));
    if (statuses.includes(415)) throw new FillError(415, "Unsupported media type");
    if (statuses.includes(413)) throw new FillError(413, "File too large");
    throw new FillError(502, "No IPFS gateway answered");
  } finally {
    clearTimeout(timer);
    // Cancel the attempts that lost the race (and any hedge not yet started).
    controller.abort();
  }
}

export async function handleMediaRequest(
  request: Request,
  env: MediaEnv,
  ctx: MediaContext,
  options: MediaOptions = {},
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return errorResponse(405, "Method not allowed");
  }
  const url = new URL(request.url);
  const ref = url.pathname.startsWith(MEDIA_ROUTE_PREFIX)
    ? parseIpfsKey(url.pathname.slice("/media/".length))
    : null;
  if (!ref) return errorResponse(400, "Not an IPFS media path");

  const head = request.method === "HEAD";
  const bucket = env.MEDIA_BUCKET;

  const stored = await bucket?.get(ref.key).catch(() => null);
  if (stored) {
    const contentType = stored.httpMetadata?.contentType || "application/octet-stream";
    if (head) await stored.body.cancel().catch(() => undefined);
    return new Response(head ? null : stored.body, { headers: mediaHeaders(contentType, "hit") });
  }

  let filled: Filled;
  try {
    filled = await fill(ref, {
      fetch: options.fetch ?? fetch,
      gateways: options.gateways ?? DEFAULT_GATEWAYS,
      maxImageBytes: options.maxImageBytes ?? MAX_IMAGE_BYTES,
      maxJsonBytes: options.maxJsonBytes ?? MAX_JSON_BYTES,
      timeoutMs: options.timeoutMs ?? FILL_TIMEOUT_MS,
    });
  } catch (error) {
    const status = error instanceof FillError ? error.status : 502;
    return errorResponse(status, error instanceof Error ? error.message : "Fill failed");
  }

  if (bucket) {
    ctx.waitUntil(
      Promise.resolve(
        bucket.put(ref.key, filled.bytes, {
          httpMetadata: { contentType: filled.contentType, cacheControl: IMMUTABLE },
        }),
      ).catch((error) => console.warn("[media] mirror write failed", ref.key, error)),
    );
  }
  return new Response(head ? null : filled.bytes, { headers: mediaHeaders(filled.contentType, "fill") });
}
